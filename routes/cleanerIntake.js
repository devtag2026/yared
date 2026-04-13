const router = require('express').Router();
const { supabase } = require('../lib/supabase');

// Store last webhook payload for debugging
let lastTallyPayload = null;
let lastExtractedFields = null;
let lastBuiltRow = null;
let lastError = null;

// ============================================
// HELPER FUNCTIONS
// ============================================

/* --- TEMPORARILY COMMENTED OUT OLD TALLY LOGIC ---
function getParam(data, ...keys) {
  for (const k of keys) {
    const v = data[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function extractTallyFields(payload) {
  const fields = {};
  
  if (payload?.data?.fields && Array.isArray(payload.data.fields)) {
    for (const field of payload.data.fields) {
      const label = field.label || field.key; // Use key if label is null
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
      
      // Handle MATRIX type (availability grid)
      if (field.type === 'MATRIX' && typeof value === 'object' && !Array.isArray(value) && field.rows && field.columns) {
        const selections = [];
        for (const [rowId, columnIds] of Object.entries(value)) {
          const row = field.rows.find(r => r.id === rowId);
          const rowText = row ? row.text : rowId;
          
          if (Array.isArray(columnIds)) {
            const colTexts = columnIds.map(colId => {
              const col = field.columns.find(c => c.id === colId);
              return col ? col.text : colId;
            });
            selections.push(`${rowText}: ${colTexts.join(', ')}`);
          }
        }
        value = selections.join('; ');
      }
      
      // Handle boolean checkboxes
      if (typeof value === 'boolean') {
        value = value ? 'Yes' : 'No';
      }
      
      // Handle file uploads - extract URL
      if (field.type === 'FILE_UPLOAD' && Array.isArray(value)) {
        const fileUrls = value.map(file => file.url || file.name || JSON.stringify(file));
        value = fileUrls.join(', ');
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

function buildCleanerRow(data) {
  // Parse experience - look for the dropdown with years text
  let yearsOfExperience = getParam(data, '5. Years of Experience', 'Years of Experience');
  
  // If not found by label, search through all fields for experience-related values
  if (!yearsOfExperience) {
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === 'string' && (value.includes('year') || value.includes('years'))) {
        if (value.includes('Less than 1') || value.includes('1–2') || value.includes('3–5') || value.includes('5+')) {
          yearsOfExperience = value;
          break;
        }
      }
    }
  }

  // Parse experience score
  let experienceScore = null;
  if (yearsOfExperience) {
    if (yearsOfExperience.includes('Less than 1')) experienceScore = 0;
    else if (yearsOfExperience.includes('1–2') || yearsOfExperience.includes('1-2')) experienceScore = 1;
    else if (yearsOfExperience.includes('3–5') || yearsOfExperience.includes('3-5')) experienceScore = 4;
    else if (yearsOfExperience.includes('5+')) experienceScore = 6;
  }

  // Get DBS consent - check for the specific consent text
  let dbsConsent = null;
  for (const [key, value] of Object.entries(data)) {
    if (key.includes('DBS') || key.includes('background check') || 
        (typeof value === 'string' && value.includes('DBS background check'))) {
      dbsConsent = 'Yes';
      break;
    }
    if (value === true && key.includes('Checkbox') && key.includes('DBS')) {
      dbsConsent = 'Yes';
      break;
    }
  }
  // Also check the extracted value
  if (getParam(data, 'Checkbox (I give LetGo Clean Co. permission to request and conduct a DBS background check on my behalf.)')) {
    dbsConsent = 'Yes';
  }

  // Get Equipment ownership
  let equipmentOwnership = null;
  for (const [key, value] of Object.entries(data)) {
    if (key.includes('equipment') || key.includes('Equipment')) {
      if (value === true || value === 'Yes' || (typeof value === 'string' && value.includes('equipment'))) {
        equipmentOwnership = 'Yes';
        break;
      }
    }
  }
  if (getParam(data, 'Checkbox (I confirm that I own and will use my own professional cleaning equipment and materials for all accepted jobs.)')) {
    equipmentOwnership = 'Yes';
  }

  // Get file uploads - Photo ID (labeled "Reliability & Verification" in Tally)
  const photoId = getParam(data, 'Reliability & Verification', 'question_qVQWDO', '1. Photo ID Upload', 'Photo ID Upload', 'Photo id');
  
  // Get insurance certificate (the file upload with null label, key: question_9Q0v9E)
  const insuranceCert = getParam(data, 'question_9Q0v9E', '3. Proof of Insurance', 'Proof of Insurance', 'Insurance Certificate');

  return {
    'Name': getParam(data, 'Name', 'name'),
    'Email': getParam(data, 'Email', 'email'),
    'Phone Number': String(getParam(data, 'Phone Number', 'Phone number', 'phone') || ''),
    'Registration Date': new Date().toISOString().split('T')[0],
    'Areas Covered': getParam(data, 'Areas Covered (boroughs, etc.)', 'Areas Covered', 'areas_covered'),
    'Service Area': getParam(data, 'Service Area', 'service_area'),
    'Availability': getParam(data, 'When Are You Usually Available? (Generally) *\n', 'When Are You Usually Available?', 'Availability', 'availability'),
    'Job Types Preferred': getParam(data, 'Job Types Preferred\n', 'Job Types Preferred', 'job_types_preferred'),
    'Years of Experience': yearsOfExperience,
    'Photo id': photoId,
    'DBS Consent': dbsConsent,
    'Insurance Certificate': insuranceCert,
    'Equipment Ownership': equipmentOwnership,
    'Notes': getParam(data, 'Notes (Optional)', 'Notes', 'notes'),
    'Active Status': 'Pending Review',
    'Acceptance Counter': '0',
    'Decline Counter': '0',
    'Last modified': new Date().toISOString(),
    'Assigned Jobs': null,
    'Experience score': experienceScore,
    'Jobs': null,
    'Jobs 2': null,
  };
}
------------------------------------------------- */

function buildCleanerRowWPForms(data) {
  // Parse experience score
  let experienceScore = null;
  const years = data.years_of_experience || '';
  if (years) {
    if (years.includes('Less than 1')) experienceScore = 0;
    else if (years.includes('1-2') || years.includes('1–2')) experienceScore = 1;
    else if (years.includes('3-5') || years.includes('3–5')) experienceScore = 4;
    else if (years.includes('5+')) experienceScore = 6;
  }

  // Parse availability into a JSON object per day
  const availability = {};
  const days = ['anytime', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

  for (const day of days) {
    // Fix the typo in anytime afternoon field name from WPForms
    const afternoonKey = day === 'anytime' ? 'anytimr_afternoon' : `${day}_afternoon`;
    const flexibleKey = day === 'monday' ? 'moday_flexible' : `${day}_flexible`;

    const check = data[`${day}_check`] || '';
    const flexible = data[flexibleKey] || '';
    const morning = data[`${day}_morning`] || '';
    const afternoon = data[afternoonKey] || '';

    // Only include the day if it's checked or any time slot is selected
    if (check || flexible || morning || afternoon) {
      availability[day] = {
        day: check,
        flexible: flexible,
        morning: morning,
        afternoon: afternoon,
      };
    }
  }

  // Format specific fields (remove || separators)
  const formatMulti = (val) => val ? val.split('||').filter(item => item.trim() !== '').join(', ') : '';

  return {
    'Name': data.name,
    'Email': data.email,
    'Phone Number': data.phone_number,
    'Registration Date': new Date().toISOString().split('T')[0],
    'Areas Covered': formatMulti(data.areas_covered),
    'Service Area': null,
    'Availability': Object.keys(availability).length > 0 ? JSON.stringify(availability) : null,
    'Job Types Preferred': formatMulti(data.Job_type_preferred),
    'Years of Experience': data.years_of_experience,
    'Photo id': Array.isArray(data.photo_id) ? data.photo_id[0] : data.photo_id,
    'DBS Consent': (data.dbs_check && String(data.dbs_check).includes('DBS')) ? 'Yes' : 'No',
    'Insurance Certificate': Array.isArray(data.proof_insurance) ? data.proof_insurance[0] : data.proof_insurance,
    'Equipment Ownership': (data.equipment_ownership && String(data.equipment_ownership).includes('equipment')) ? 'Yes' : 'No',
    'Notes': data.notes,
    'Active Status': 'Pending Review',
    'Acceptance Counter': '0',
    'Decline Counter': '0',
    'Last modified': new Date().toISOString(),
    'Assigned Jobs': null,
    'Experience score': experienceScore,
    'Jobs': null,
    'Jobs 2': null,
  };
}

// ============================================
// ROUTE 1: WEBHOOK - Receives WPForms data
// ============================================
router.post('/webhook', async (req, res) => {
  console.log('\n========== 📋 Cleaner Intake WPForms Submission Received ==========');
  console.log('Timestamp:', new Date().toISOString());
  console.log('Headers:', JSON.stringify(req.headers, null, 2));
  console.log('Body:', JSON.stringify(req.body, null, 2));
  console.log('=================================================================\n');

  // Store for debugging
  lastTallyPayload = req.body;
  lastError = null;

  try {
    const row = buildCleanerRowWPForms(req.body);
    lastBuiltRow = row;
    
    console.log('[cleaner-webhook] Built row:', JSON.stringify(row, null, 2));

    if (!row['Name']) {
      console.error('[cleaner-webhook] Missing required field: Name');
      const errMsg = 'We could not process your application because the name field was missing. Please go back and fill in the form again.';
      lastError = errMsg;
      return res.status(200).json({ success: false, error: errMsg });
    }

    // Insert to Supabase
    const { data: insertedData, error: insertError } = await supabase
      .from('Cleaners intake')
      .insert([row])
      .select();

    if (insertError) {
      console.error('[cleaner-webhook] Supabase insert error:', JSON.stringify(insertError, null, 2));
      const errMsg = 'We were unable to save your application at this time. Please try submitting the form again in a few minutes.';
      lastError = insertError;
      return res.status(200).json({ 
        success: false, 
        error: errMsg,
        details: insertError.message
      });
    }

    console.log('[cleaner-webhook] Supabase insert successful:', insertedData);

    return res.status(200).json({ 
      success: true, 
      message: 'Cleaner registration saved successfully',
      data: insertedData
    });

  } catch (err) {
    console.error('[cleaner-webhook] Error:', err);
    const errMsg = 'Something went wrong while processing your application. Please try again in a few minutes. If this keeps happening, please contact us directly.';
    lastError = err.message;
    return res.status(200).json({ success: false, error: errMsg });
  }
});

// ============================================
// ROUTE 2: SUCCESS PAGE - Redirect after form submit
// ============================================
router.get('/success', (req, res) => {
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Registration Successful</title>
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
    <h1>Registration Successful!</h1>
    <p>Thank you for registering as a cleaner with <span class="highlight">LetGo Clean Co.</span></p>
    <p>We've received your application and will review it shortly. You'll hear from us within <strong>24-48 hours</strong>.</p>
    <p style="margin-top: 2rem; font-size: 0.9rem; color: #888;">You can close this window now.</p>
  </div>
</body>
</html>
`;
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// ============================================
// ROUTE 3: TEST INSERT - Test with dummy data
// ============================================
router.get('/test-insert', async (req, res) => {
  console.log('[cleaner-test] Testing Supabase connection...');
  
  const testRow = {
    'Name': 'Test Cleaner',
    'Email': 'testcleaner@example.com',
    'Phone Number': '07123456789',
    'Registration Date': new Date().toISOString().split('T')[0],
    'Areas Covered': 'North London, Central London',
    'Service Area': null,
    'Availability': 'Morning, Afternoon',
    'Job Types Preferred': 'End of Tenancy, Deep Clean',
    'Years of Experience': '5',
    'Photo id': 'https://example.com/photo.jpg',
    'DBS Consent': 'Yes',
    'Insurance Certificate': 'https://example.com/insurance.pdf',
    'Equipment Ownership': 'Yes',
    'Notes': 'Test cleaner entry',
    'Active Status': 'Pending Review',
    'Acceptance Counter': '0',
    'Decline Counter': '0',
    'Last modified': new Date().toISOString(),
    'Assigned Jobs': null,
    'Experience score': 5,
    'Jobs': null,
    'Jobs 2': null,
  };

  console.log('[cleaner-test] Inserting test row:', JSON.stringify(testRow, null, 2));

  try {
    const { data, error } = await supabase
      .from('Cleaners intake')
      .insert([testRow])
      .select();

    if (error) {
      console.error('[cleaner-test] Supabase error:', JSON.stringify(error, null, 2));
      return res.status(500).json({ 
        success: false, 
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code
      });
    }

    console.log('[cleaner-test] Success! Inserted:', data);
    return res.json({ 
      success: true, 
      message: 'Test insert successful!',
      data 
    });

  } catch (err) {
    console.error('[cleaner-test] Exception:', err);
    return res.status(500).json({ 
      success: false, 
      error: err.message
    });
  }
});

// ============================================
// ROUTE 4: DEBUG - View last Tally payload
// ============================================
router.get('/debug-payload', (req, res) => {
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Debug: Cleaner Form Payload</title>
  <style>
    body { font-family: monospace; padding: 20px; background: #1e1e1e; color: #d4d4d4; }
    h2 { color: #38ef7d; border-bottom: 1px solid #444; padding-bottom: 10px; }
    pre { background: #2d2d2d; padding: 15px; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; }
    .section { margin-bottom: 30px; }
    .error { color: #f14c4c; }
    button { padding: 10px 20px; margin: 10px 5px 10px 0; cursor: pointer; }
  </style>
</head>
<body>
  <h1>Debug: Cleaner Intake Form</h1>
  <button onclick="location.reload()">Refresh</button>
  <button onclick="navigator.clipboard.writeText(document.getElementById('raw').textContent)">Copy Raw Payload</button>
  
  <div class="section">
    <h2>1. Raw Tally Payload</h2>
    <pre id="raw">${lastTallyPayload ? JSON.stringify(lastTallyPayload, null, 2) : 'No webhook received yet. Submit the Tally form first.'}</pre>
  </div>

  <div class="section">
    <h2>2. Extracted Fields</h2>
    <pre>${lastExtractedFields ? JSON.stringify(lastExtractedFields, null, 2) : 'No data extracted yet.'}</pre>
  </div>

  <div class="section">
    <h2>3. Built Row (for Supabase)</h2>
    <pre>${lastBuiltRow ? JSON.stringify(lastBuiltRow, null, 2) : 'No row built yet.'}</pre>
  </div>

  <div class="section">
    <h2>4. Last Error (if any)</h2>
    <pre class="error">${lastError ? JSON.stringify(lastError, null, 2) : 'No errors.'}</pre>
  </div>
</body>
</html>
`;
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

module.exports = router;