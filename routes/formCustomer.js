const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const { supabase } = require('../lib/supabase');
const config = require('../config');
const Stripe = require('stripe');

const stripe = config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null;

// In-memory store for pending submissions (use Redis in production)
const pendingSubmissions = new Map();

// Store last webhook payload for debugging
let lastTallyPayload = null;
let lastExtractedFields = null;
let lastBuiltRow = null;

// ============================================
// HELPER FUNCTIONS
// ============================================

function getParam(data, ...keys) {
  for (const k of keys) {
    const v = data[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function extractTallyFields(payload) {
  // Tally webhook sends data in a nested structure
  // { data: { fields: [ { label, value, options }, ... ] } }
  const fields = {};
  
  if (payload?.data?.fields && Array.isArray(payload.data.fields)) {
    for (const field of payload.data.fields) {
      const label = field.label;
      if (!label) continue;
      
      let value = field.value;
      
      // Handle MULTIPLE_CHOICE, DROPDOWN, CHECKBOXES - extract text from options
      if (Array.isArray(value) && field.options) {
        const selectedTexts = value.map(selectedId => {
          const option = field.options.find(opt => opt.id === selectedId);
          return option ? option.text : selectedId;
        });
        value = selectedTexts.join(', ');
      }
      
      // Handle boolean checkboxes
      if (typeof value === 'boolean') {
        value = value ? 'Yes' : 'No';
      }
      
      // Store by label
      fields[label] = value;
      
      // Also store by key for backup
      if (field.key) {
        fields[field.key] = value;
      }
    }
  }
  
  // Add responseId/submissionId
  if (payload?.data?.responseId) {
    fields['responseId'] = payload.data.responseId;
    fields['submissionId'] = payload.data.submissionId;
  }
  
  return fields;
}

function buildSubmissionRow(data) {
  const bathrooms = getParam(data, 'No of Bathrooms', 'Number of Bathrooms', 'bathrooms');
  return {
    'Submission id': getParam(data, 'Submission id', 'submission_id', 'responseId') || uuidv4(),
    'Name': getParam(data, 'Name', 'name'),
    'Email': getParam(data, 'Email', 'email'),
    'Customers': getParam(data, 'Customers', 'customers'),
    'Phone number': getParam(data, 'Phone number', 'phone', 'Phone'),
    'Postal code': getParam(data, 'Postal code', 'Postcode', 'postal_code', 'postcode'),
    'Cleaning Type': getParam(data, 'Cleaning Type', 'cleaning_type'),
    'No of Bedrooms': getParam(data, 'No of Bedrooms', 'Number of Bedrooms', 'bedrooms'),
    'No of Bathrooms': bathrooms != null ? (isNaN(Number(bathrooms)) ? null : Number(bathrooms)) : null,
    'Extras': getParam(data, 'Extras', 'Any Extras?', 'extras'),
    'Preferred Date': getParam(data, 'Preferred Date', 'preferred_date'),
    'Time preference': getParam(data, 'Time preference', 'Time Preference', 'time_preference'),
    'Quote': getParam(data, 'Quote', 'Final quote', 'quote'),
    'Areas convered': getParam(data, 'Areas convered', 'areas_covered'),
    'Do You Bring Your Own Equipment?': getParam(data, 'Do You Bring Your Own Equipment?', 'bring_equipment'),
    'Attachment Summary': getParam(data, 'Attachment Summary', 'attachment_summary'),
    'Card Capture Status': 'pending_payment',
    'Pasted field 2': getParam(data, 'Pasted field 2', 'pasted_field_2'),
    'Pasted field 3': getParam(data, 'Pasted field 3', 'pasted_field_3'),
    'Jobs': getParam(data, 'Jobs', 'jobs'),
  };
}

// ============================================
// ROUTE 1: WEBHOOK - Receives Tally data (background)
// ============================================
router.post('/webhook', async (req, res) => {
  console.log('[webhook] Received Tally webhook');
  console.log('[webhook] Raw payload:', JSON.stringify(req.body, null, 2));

  // Store for debugging
  lastTallyPayload = req.body;

  try {
    // Extract fields from Tally's nested structure
    const data = extractTallyFields(req.body);
    console.log('[webhook] Extracted fields:', JSON.stringify(data, null, 2));
    
    // Store for debugging
    lastExtractedFields = data;

    const row = buildSubmissionRow(data);
    const submissionId = row['Submission id'];
    
    // Store for debugging
    lastBuiltRow = row;
    
    console.log('[webhook] Built row with submission ID:', submissionId);
    console.log('[webhook] Row to insert:', JSON.stringify(row, null, 2));

    // 1. Insert to Supabase
    const { error: insertError } = await supabase
      .from('Submission')
      .insert([row]);

    if (insertError) {
      console.error('[webhook] Supabase insert error:', insertError);
      pendingSubmissions.set(submissionId, { 
        status: 'error', 
        error: 'Database insert failed' 
      });
      return res.status(200).json({ success: false, error: 'Database insert failed' });
    }

    console.log('[webhook] Supabase insert successful');

    // 2. Create Stripe checkout session
    if (!stripe || !config.STRIPE_PRICE_ID) {
      console.warn('[webhook] Stripe not configured');
      pendingSubmissions.set(submissionId, { 
        status: 'error', 
        error: 'Payment not configured' 
      });
      return res.status(200).json({ success: false, error: 'Payment not configured' });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: config.STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${config.BASE_URL}/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=${encodeURIComponent(submissionId)}`,
      cancel_url: `${config.BASE_URL}/api/payment-cancelled`,
      metadata: { submission_id: submissionId },
    });

    console.log('[webhook] Stripe session created:', session.url);

    // 3. Store the Stripe URL for the processing page to fetch
    pendingSubmissions.set(submissionId, {
      status: 'ready',
      stripeUrl: session.url,
      createdAt: Date.now()
    });

    // Also store by responseId if available (Tally's ID)
    const tallyResponseId = req.body?.data?.responseId;
    if (tallyResponseId) {
      pendingSubmissions.set(tallyResponseId, {
        status: 'ready',
        stripeUrl: session.url,
        submissionId: submissionId,
        createdAt: Date.now()
      });
      console.log('[webhook] Also stored under Tally responseId:', tallyResponseId);
    }

    return res.status(200).json({ success: true, submissionId });

  } catch (err) {
    console.error('[webhook] Error:', err);
    return res.status(200).json({ success: false, error: err.message });
  }
});

// ============================================
// ROUTE 2: PROCESSING PAGE - User sees this while waiting
// ============================================
router.get('/processing', (req, res) => {
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Processing Your Booking...</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      padding: 20px;
    }
    .container {
      background: white;
      padding: 3rem;
      border-radius: 16px;
      box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);
      text-align: center;
      max-width: 400px;
      width: 100%;
    }
    .spinner {
      width: 50px;
      height: 50px;
      border: 4px solid #f3f3f3;
      border-top: 4px solid #667eea;
      border-radius: 50%;
      animation: spin 1s linear infinite;
      margin: 0 auto 1.5rem;
    }
    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    h1 { color: #1a1a2e; font-size: 1.5rem; margin-bottom: 0.5rem; }
    p { color: #666; margin-bottom: 1rem; }
    .status { font-size: 0.9rem; color: #888; }
    .error { color: #e53e3e; }
    .retry-btn {
      display: none;
      margin-top: 1rem;
      padding: 0.75rem 1.5rem;
      background: #667eea;
      color: white;
      border: none;
      border-radius: 8px;
      cursor: pointer;
      font-size: 1rem;
    }
    .retry-btn:hover { background: #5a67d8; }
  </style>
</head>
<body>
  <div class="container">
    <div class="spinner" id="spinner"></div>
    <h1 id="title">Processing Your Booking</h1>
    <p id="message">Please wait while we prepare your secure payment...</p>
    <p class="status" id="status">Connecting...</p>
    <button class="retry-btn" id="retryBtn" onclick="location.reload()">Try Again</button>
  </div>

  <script>
    // Use relative URLs to avoid CORS/mixed content issues
    const CHECK_URL = '/api/form/check-status';
    const ERROR_URL = '/api/form/error';
    let attempts = 0;
    const maxAttempts = 30; // 30 seconds max wait

    async function checkStatus() {
      attempts++;
      document.getElementById('status').textContent = 'Checking... (' + attempts + ')';

      try {
        const response = await fetch(CHECK_URL);
        const data = await response.json();

        if (data.status === 'ready' && data.stripeUrl) {
          document.getElementById('status').textContent = 'Redirecting to payment...';
          window.location.href = data.stripeUrl;
          return;
        }

        if (data.status === 'error') {
          showError(data.error || 'Something went wrong');
          return;
        }

        // Still pending
        if (attempts >= maxAttempts) {
          showError('Request timed out. Please try again.');
          return;
        }

        // Check again in 1 second
        setTimeout(checkStatus, 1000);

      } catch (err) {
        console.error('Check error:', err);
        if (attempts >= maxAttempts) {
          showError('Connection error. Please try again.');
        } else {
          setTimeout(checkStatus, 1000);
        }
      }
    }

    function showError(msg) {
      document.getElementById('spinner').style.display = 'none';
      document.getElementById('title').textContent = 'Oops!';
      document.getElementById('title').classList.add('error');
      document.getElementById('message').textContent = msg;
      document.getElementById('message').classList.add('error');
      document.getElementById('status').style.display = 'none';
      document.getElementById('retryBtn').style.display = 'inline-block';
    }

    // Start checking after a short delay (give webhook time to process)
    setTimeout(checkStatus, 1500);
  </script>
</body>
</html>
`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// ============================================
// ROUTE 3: CHECK STATUS - Called by processing page
// ============================================
router.get('/check-status', (req, res) => {
  // Get the most recent pending submission
  // In production, use a session ID or cookie to match the right submission
  
  let latestReady = null;
  let latestTime = 0;

  for (const [id, data] of pendingSubmissions.entries()) {
    if (data.status === 'ready' && data.createdAt > latestTime) {
      latestTime = data.createdAt;
      latestReady = { id, ...data };
    }
  }

  if (latestReady) {
    // Clean up after sending
    pendingSubmissions.delete(latestReady.id);
    return res.json({
      status: 'ready',
      stripeUrl: latestReady.stripeUrl
    });
  }

  // Check for errors
  for (const [id, data] of pendingSubmissions.entries()) {
    if (data.status === 'error') {
      pendingSubmissions.delete(id);
      return res.json({
        status: 'error',
        error: data.error
      });
    }
  }

  // Still pending
  return res.json({ status: 'pending' });
});

// ============================================
// ROUTE 4: ERROR PAGE
// ============================================
router.get('/error', (req, res) => {
  const message = req.query.message || 'Something went wrong with your booking.';
  
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Booking Error</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      background: #f7f7f7;
      padding: 20px;
    }
    .container {
      background: white;
      padding: 2rem;
      border-radius: 12px;
      box-shadow: 0 4px 6px rgba(0,0,0,0.1);
      text-align: center;
      max-width: 400px;
    }
    h1 { color: #e53e3e; margin-bottom: 1rem; }
    p { color: #666; margin-bottom: 1.5rem; }
    a {
      display: inline-block;
      padding: 0.75rem 1.5rem;
      background: #667eea;
      color: white;
      text-decoration: none;
      border-radius: 8px;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>⚠️ Booking Error</h1>
    <p>${message}</p>
    <p>Your card has not been charged.</p>
    <a href="/">Try Again</a>
  </div>
</body>
</html>
`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// Cleanup old pending submissions (run periodically)
setInterval(() => {
  const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
  for (const [id, data] of pendingSubmissions.entries()) {
    if (data.createdAt && data.createdAt < fiveMinutesAgo) {
      pendingSubmissions.delete(id);
    }
  }
}, 60 * 1000);

// ============================================
// ROUTE 5: TEST ENDPOINT - Insert dummy data to test Supabase
// ============================================
router.get('/test-insert', async (req, res) => {
  console.log('[test-insert] Testing Supabase connection...');
  
  const testRow = {
    'Submission id': `test-${uuidv4()}`,
    'Name': 'Test User',
    'Email': 'test@example.com',
    'Customers': null,
    'Phone number': '1234567890',
    'Postal code': '12345',
    'Cleaning Type': 'Standard Clean',
    'No of Bedrooms': '3',
    'No of Bathrooms': 2,  // bigint
    'Extras': 'None',
    'Preferred Date': '2024-01-15',
    'Time preference': 'Morning',
    'Quote': '150',
    'Areas convered': null,
    'Do You Bring Your Own Equipment?': 'Yes',
    'Attachment Summary': null,
    'Card Capture Status': 'pending_payment',
    'Pasted field 2': null,
    'Pasted field 3': null,
    'Jobs': null,
  };

  console.log('[test-insert] Inserting test row:', JSON.stringify(testRow, null, 2));

  try {
    const { data, error } = await supabase
      .from('Submission')
      .insert([testRow])
      .select();

    if (error) {
      console.error('[test-insert] Supabase error:', JSON.stringify(error, null, 2));
      return res.status(500).json({ 
        success: false, 
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
        fullError: error
      });
    }

    console.log('[test-insert] Success! Inserted:', data);
    return res.json({ 
      success: true, 
      message: 'Test insert successful!',
      data 
    });

  } catch (err) {
    console.error('[test-insert] Exception:', err);
    return res.status(500).json({ 
      success: false, 
      error: err.message,
      stack: err.stack
    });
  }
});

// ============================================
// ROUTE 6: DEBUG - Check Supabase connection
// ============================================
router.get('/debug-supabase', async (req, res) => {
  try {
    // Try a simple query
    const { data, error } = await supabase
      .from('Submission')
      .select('*')
      .limit(1);

    if (error) {
      return res.json({
        connected: false,
        error: error.message,
        details: error
      });
    }

    return res.json({
      connected: true,
      message: 'Supabase connection OK',
      sampleRow: data
    });

  } catch (err) {
    return res.json({
      connected: false,
      error: err.message
    });
  }
});

// ============================================
// ROUTE 7: DEBUG - View last Tally payload
// ============================================
router.get('/debug-payload', (req, res) => {
  const mappingResult = lastExtractedFields ? checkFieldMapping(lastExtractedFields) : 'Submit form first to see field mapping.';
  
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Debug: Last Tally Payload</title>
  <style>
    body { font-family: monospace; padding: 20px; background: #1e1e1e; color: #d4d4d4; }
    h2 { color: #569cd6; border-bottom: 1px solid #444; padding-bottom: 10px; }
    pre { background: #2d2d2d; padding: 15px; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; }
    .section { margin-bottom: 30px; }
    .success { color: #4ec9b0; }
    .error { color: #f14c4c; }
    .null { color: #888; }
    button { padding: 10px 20px; margin: 10px 5px 10px 0; cursor: pointer; }
  </style>
</head>
<body>
  <h1>Debug: Last Tally Webhook Payload</h1>
  <button onclick="location.reload()">Refresh</button>
  <button onclick="navigator.clipboard.writeText(document.getElementById('raw').textContent)">Copy Raw Payload</button>
  
  <div class="section">
    <h2>1. Raw Tally Payload (what Tally sent)</h2>
    <pre id="raw">${lastTallyPayload ? JSON.stringify(lastTallyPayload, null, 2) : 'No webhook received yet. Submit the Tally form first.'}</pre>
  </div>

  <div class="section">
    <h2>2. Extracted Fields (after parsing)</h2>
    <pre>${lastExtractedFields ? JSON.stringify(lastExtractedFields, null, 2) : 'No data extracted yet.'}</pre>
  </div>

  <div class="section">
    <h2>3. Built Row (what we try to insert into Supabase)</h2>
    <pre>${lastBuiltRow ? JSON.stringify(lastBuiltRow, null, 2) : 'No row built yet.'}</pre>
  </div>

  <div class="section">
    <h2>4. Field Mapping Check</h2>
    <pre>${mappingResult}</pre>
  </div>
</body>
</html>
`;
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// Helper function to check field mapping
function checkFieldMapping(fields) {
  const expectedFields = [
    'Name', 'Email', 'Phone number', 'Postal code', 'Cleaning Type',
    'No of Bedrooms', 'No of Bathrooms', 'Extras', 'Preferred Date',
    'Time preference', 'Quote'
  ];
  
  let result = 'Field Mapping Status:\n';
  result += '==================================================\n\n';
  
  for (const expected of expectedFields) {
    const found = Object.keys(fields).find(k => 
      k.toLowerCase().includes(expected.toLowerCase().split(' ')[0])
    );
    
    if (fields[expected]) {
      result += 'OK: "' + expected + '" = "' + fields[expected] + '"\n';
    } else if (found) {
      result += 'WARN: "' + expected + '" not found, but found "' + found + '" = "' + fields[found] + '"\n';
    } else {
      result += 'MISSING: "' + expected + '" = NOT FOUND\n';
    }
  }
  
  result += '\n==================================================\n';
  result += '\nAll fields received from Tally:\n';
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== 'object') {
      result += '  - "' + key + '" = "' + value + '"\n';
    }
  }
  
  return result;
}

module.exports = router;