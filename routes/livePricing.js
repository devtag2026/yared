const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const { supabase } = require('../lib/supabase');
const config = require('../config');
const Stripe = require('stripe');

const stripe = config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null;

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Extracts only digits from a string and returns as a number.
 * Useful for fields like "3 beds" or "2 bathrooms".
 */
function cleanNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return val;
  const match = val.toString().match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}


/**
 * Build the Extras JSON object from WPForms data.
 * Only includes non-empty sections relevant to the cleaning type.
 */
function buildExtras(data) {
  const extras = {};

  // --- Condition (pick whichever condition field is non-empty) ---
  const condition = data.condition1 || data.condition2 || data.condition3;
  if (condition) {
    extras.condition = condition;
  }

  // --- Common Add-ons (oven, fridge, windows) ---
  const addons = {};
  if (data.oven_cleaning_1) {
    addons.oven_cleaning = data.oven_cleaning_2 || data.oven_cleaning_1;
  }
  if (data.inside_fridge_1) {
    addons.inside_fridge = data.inside_fridge_2 ? Number(data.inside_fridge_2) : data.inside_fridge_1;
  }
  if (data.inside_windows) {
    addons.inside_windows = data.numbers ? Number(data.numbers) : true;
  }
  /* 
  if (data.total_addons) {
    addons.total_addons = data.total_addons;
  }
  */
  if (Object.keys(addons).length > 0) {
    extras.addons = addons;
  }

  // --- Carpet/Upholstery items (only for Carpet/Upholstery type) ---
  const carpetFields = {
    carpet_cleaning: data.carpet_cleaning,
    rug_cleaning: data.rug_cleaning,
    '2_seat_sofa': data['2_seat_sofa'],
    '3_seat_sofa': data['3_seat_sofa'],
    single_mattress: data.single_mattress,
    double_mattress: data.double_mattress,
    king_mattress: data.king_mattress,
    dining_chair: data.dining_chair,
    other_items: data.other_items,
  };

  const carpetItems = {};
  for (const [key, val] of Object.entries(carpetFields)) {
    if (val && val !== '') {
      carpetItems[key] = Number(val) || val;
    }
  }
  if (Object.keys(carpetItems).length > 0) {
    extras.carpet_items = carpetItems;
    if (data.options) {
      extras.carpet_options = data.options.split('||').filter(s => s.trim() !== '').join(', ');
    }
  }

  // --- Airbnb-specific fields ---
  const airbnbFields = {};
  if (data.linen_change) airbnbFields.linen_change = data.linen_change;
  if (data.no_of_beds) airbnbFields.no_of_beds = cleanNumber(data.no_of_beds);
  if (data.consumable_restock) airbnbFields.consumable_restock = data.consumable_restock;
  if (data.urgent_sameday) airbnbFields.urgent_sameday = data.urgent_sameday;
  if (data.amount) airbnbFields.amount = cleanNumber(data.amount);


  if (Object.keys(airbnbFields).length > 0) {
    extras.airbnb = airbnbFields;
  }

  // --- Office-specific fields ---
  const officeFields = {};
  if (data.office_size) officeFields.office_size = data.office_size;
  if (data.no_of_washrooms) officeFields.no_of_washrooms = cleanNumber(data.no_of_washrooms);
  if (data.kitchenette_area) officeFields.kitchenette_area = data.kitchenette_area;
  if (data.internal_glass) officeFields.internal_glass = data.internal_glass;


  if (Object.keys(officeFields).length > 0) {
    extras.office = officeFields;
  }

  return Object.keys(extras).length > 0 ? JSON.stringify(extras) : null;
}

/**
 * Extract the quote value — only one total_quote_* field will be populated.
 * Returns the numeric string WITHOUT the pound sign.
 */
function extractQuote(data) {
  const quote = data.total_quote_end_of_tenancy
    || data.total_quote_deep_clean
    || data.total_quote_after_builders
    || data.total_quote_carpet
    || data.total_quote_bnb
    || data.total_quote_office
    || null;

  return quote ? quote.replace(/£|&pound;/g, '').replace(/,/g, '').trim() : null;
}

/**
 * Extract the preferred date from the date object.
 * WPForms sends: { value: "04/10/2026", unix: 1775779200 }
 */
function extractDate(dateField) {
  if (!dateField) return null;
  if (typeof dateField === 'object' && dateField.value) {
    return dateField.value;
  }
  if (typeof dateField === 'string') {
    return dateField;
  }
  return null;
}

/**
 * Build the full Supabase row for the Submission table.
 */
function buildSubmissionRowWPForms(data) {
  const bathrooms = data.no_of_bathrooms;

  return {
    'Submission id': uuidv4(),
    'Name': data.name || null,
    'Email': data.email || null,
    'Customers': null,
    'Phone number': data.phone || null,
    'Postal code': data.post_code || null,
    'Cleaning Type': data.cleaning_type || null,
    'No of Bedrooms': cleanNumber(data.no_of_bedrooms),
    'No of Bathrooms': cleanNumber(data.no_of_bathrooms),
    'Extras': buildExtras(data),

    'Preferred Date': extractDate(data.date),
    'Time preference': data.time_preference || null,
    'Quote': extractQuote(data),
    'Areas convered': null,
    'Do You Bring Your Own Equipment?': null,
    'Attachment Summary': null,
    'Card Capture Status': 'pending_payment',
    'Pasted field 2': null,
    'Pasted field 3': null,
    'Jobs': null,
  };
}

// ============================================
// ROUTE 1: CREATE CHECKOUT - Called by processing page
// Receives form data, inserts to Supabase, creates Stripe session, returns checkout URL
// ============================================
router.post('/create-checkout', async (req, res) => {
  console.log('\n========== LivePricing Create Checkout ==========');
  console.log('Timestamp:', new Date().toISOString());
  console.log('Body:', JSON.stringify(req.body, null, 2));
  console.log('=================================================\n');

  try {
    const row = buildSubmissionRowWPForms(req.body);
    const submissionId = row['Submission id'];

    console.log('[create-checkout] Built row:', JSON.stringify(row, null, 2));

    if (!row['Name']) {
      console.error('[create-checkout] Missing required field: Name');
      return res.status(400).json({
        success: false,
        error: 'We could not process your booking because the name field was missing. Please go back and fill in the form again.'
      });
    }

    // 1. Insert to Supabase
    const { data: insertedData, error: insertError } = await supabase
      .from('Submission')
      .insert([row])
      .select();

    if (insertError) {
      console.error('[create-checkout] Supabase insert error:', JSON.stringify(insertError, null, 2));
      return res.status(500).json({
        success: false,
        error: 'We were unable to save your booking details at this time. Please try submitting the form again in a few minutes.',
        details: insertError.message
      });
    }

    console.log('[create-checkout] Supabase insert successful:', insertedData);

    // 2. Validate Stripe and quote amount
    if (!stripe) {
      console.warn('[create-checkout] Stripe not configured (STRIPE_SECRET_KEY missing)');
      return res.status(500).json({
        success: false,
        error: 'Our payment system is temporarily unavailable. Please try again later or contact us directly to book.'
      });
    }

    const quoteAmount = parseFloat(row['Quote']);
    if (!quoteAmount || isNaN(quoteAmount) || quoteAmount <= 0) {
      console.warn('[create-checkout] Invalid quote amount:', row['Quote']);
      return res.status(400).json({
        success: false,
        error: 'We were unable to calculate a valid quote for your booking. Please try again or contact us for a manual quote.'
      });
    }

    // 3. Create Stripe Checkout Session
    const cleaningType = row['Cleaning Type'] || 'Cleaning';
    const customerName = row['Name'] || 'Customer';
    const customerEmail = row['Email'];

    const sessionConfig = {
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'gbp',
          product_data: {
            name: `${cleaningType} Service`,
            description: `Cleaning service for ${customerName}`,
          },
          unit_amount: Math.round(quoteAmount * 100),
        },
        quantity: 1,
      }],
      success_url: `${config.BASE_URL}/api/livePricing/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=${encodeURIComponent(submissionId)}`,
      cancel_url: `${config.BASE_URL}/api/livePricing/payment-cancelled?submission=${encodeURIComponent(submissionId)}`,
      metadata: {
        submission_id: submissionId,
        cleaning_type: cleaningType,
      },
    };

    if (customerEmail) {
      sessionConfig.customer_email = customerEmail;
    }

    const session = await stripe.checkout.sessions.create(sessionConfig);

    console.log('[create-checkout] Stripe session created:', session.url);
    console.log('[create-checkout] Submission ID:', submissionId);

    return res.status(200).json({
      success: true,
      stripeUrl: session.url,
      submissionId: submissionId,
    });

  } catch (err) {
    console.error('[create-checkout] Error:', err);
    return res.status(500).json({
      success: false,
      error: 'Something went wrong while processing your booking. Please try again in a few minutes. If this keeps happening, please contact us directly.'
    });
  }
});

// ============================================
// ROUTE 2: PROCESSING PAGE - User lands here after WPForms submit
// Reads form data from query params, POSTs to /create-checkout, redirects to Stripe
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
      max-width: 420px;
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
    (function() {
      var statusEl = document.getElementById('status');

      // Collect all query params as form data
      var params = new URLSearchParams(window.location.search);
      var formData = {};
      params.forEach(function(value, key) {
        formData[key] = value;
      });

      // Check we have data to work with
      if (!formData.name && !formData.email) {
        showError('No booking data received. Please go back and submit the form again.');
        return;
      }

      statusEl.textContent = 'Creating your checkout session...';

      fetch('/api/livePricing/create-checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': 'true'
        },
        body: JSON.stringify(formData)
      })
      .then(function(response) { return response.json(); })
      .then(function(data) {
        if (data.success && data.stripeUrl) {
          statusEl.textContent = 'Redirecting to payment...';
          window.location.href = data.stripeUrl;
        } else {
          showError(data.error || 'Something went wrong while creating your checkout session.');
        }
      })
      .catch(function(err) {
        console.error('Checkout error:', err);
        showError('We had trouble connecting to our server. Please check your internet connection and try again.');
      });

      function showError(msg) {
        document.getElementById('spinner').style.display = 'none';
        document.getElementById('title').textContent = 'Something Went Wrong';
        document.getElementById('title').classList.add('error');
        document.getElementById('message').innerHTML = msg + '<br><br><span style="font-size: 0.85rem; color: #888;">If you continue to experience issues, please contact us at <a href="mailto:info@letgocleaning.co.uk" style="color: #667eea;">info@letgocleaning.co.uk</a></span>';
        document.getElementById('message').classList.add('error');
        document.getElementById('status').style.display = 'none';
        document.getElementById('retryBtn').style.display = 'inline-block';
      }
    })();
  </script>
</body>
</html>
`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// ============================================
// ROUTE 4: PAYMENT SUCCESS - Stripe redirects here after payment
// ============================================
router.get('/payment-success', async (req, res) => {
  const { session_id, submission } = req.query;

  console.log('[livePricing] Payment success callback');
  console.log('[livePricing] Session ID:', session_id);
  console.log('[livePricing] Submission ID:', submission);

  try {
    // Update Supabase record to 'paid'
    if (submission) {
      const { error: updateError } = await supabase
        .from('Submission')
        .update({ 'Card Capture Status': 'paid' })
        .eq('Submission id', submission);

      if (updateError) {
        console.error('[livePricing] Supabase update error:', updateError);
      } else {
        console.log('[livePricing] Supabase status updated to "paid" for:', submission);
      }
    }
  } catch (err) {
    console.error('[livePricing] Error updating payment status:', err);
  }

  // Show success page to user
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Payment Successful</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      background: linear-gradient(135deg, #11998e 0%, #38ef7d 100%);
      padding: 20px;
    }
    .container {
      background: white;
      padding: 3rem;
      border-radius: 16px;
      box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);
      text-align: center;
      max-width: 500px;
      width: 100%;
    }
    .checkmark {
      width: 80px;
      height: 80px;
      border-radius: 50%;
      background: #38ef7d;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1.5rem;
      font-size: 40px;
    }
    h1 { color: #1a1a2e; font-size: 1.8rem; margin-bottom: 1rem; }
    p { color: #666; margin-bottom: 1rem; line-height: 1.6; }
    .highlight { color: #11998e; font-weight: 600; }
  </style>
</head>
<body>
  <div class="container">
    <div class="checkmark">✓</div>
    <h1>Payment Successful!</h1>
    <p>Thank you for your booking with <span class="highlight">LetGo Clean Co.</span></p>
    <p>Your payment has been processed successfully. We'll be in touch shortly to confirm your cleaning appointment.</p>
    <p style="margin-top: 2rem; font-size: 0.9rem; color: #888;">You can close this window now.</p>
  </div>
</body>
</html>
`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// ============================================
// ROUTE 5: PAYMENT CANCELLED - Stripe redirects here if user cancels
// ============================================
router.get('/payment-cancelled', (req, res) => {
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Payment Cancelled</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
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
      padding: 3rem;
      border-radius: 16px;
      box-shadow: 0 4px 6px rgba(0,0,0,0.1);
      text-align: center;
      max-width: 450px;
      width: 100%;
    }
    .icon { font-size: 48px; margin-bottom: 1rem; }
    h1 { color: #e53e3e; font-size: 1.5rem; margin-bottom: 1rem; }
    p { color: #666; margin-bottom: 1rem; line-height: 1.6; }
    a {
      display: inline-block;
      margin-top: 1rem;
      padding: 0.75rem 1.5rem;
      background: #667eea;
      color: white;
      text-decoration: none;
      border-radius: 8px;
      font-size: 1rem;
    }
    a:hover { background: #5a67d8; }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon">⚠️</div>
    <h1>Payment Cancelled</h1>
    <p>Your payment was not completed. Your card has <strong>not</strong> been charged.</p>
    <p>If you'd like to try again, please submit a new booking request.</p>
    <a href="https://letgocleaning.co.uk">Return to Website</a>
  </div>
</body>
</html>
`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

module.exports = router;
