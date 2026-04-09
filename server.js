require('dotenv').config();

const express = require('express');

const bodyParser = require('body-parser');
const mongoose = require('mongoose');

// Import config
const config = require('./config');

// Import models
const JobOffer = require('./models/jobOffer');

// Import middleware
const { verifySignature } = require('./middleware/verifySignature');

// Import routes
const generateLinkRoutes = require('./routes/generateLink');
const offerRoutes = require('./routes/offer');
const respondRoutes = require('./routes/respond');
const expireJobRoutes = require('./routes/expireJob');
const tallyRoutes = require('./routes/tally');
const stripeRoutes = require('./routes/stripe');
const formCustomerRoutes = require('./routes/formCustomer');
const cleanerIntakeRoutes = require('./routes/cleanerIntake');
const livePricingRoutes = require('./routes/livePricing');
const app = express();

// --- MIDDLEWARE ---
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// --- MONGODB CONNECTION ---
mongoose.connect(config.MONGODB_URI)
    .then(() => console.log('✅ MongoDB Connected'))
    .catch(err => {
        console.error('❌ MongoDB Connection Error:', err);
        process.exit(1);
    });

// --- ROUTE HANDLERS ---
app.use('/api', generateLinkRoutes);
app.use('/', offerRoutes);
app.use('/api', respondRoutes);
app.use('/api', expireJobRoutes);
app.use('/api', tallyRoutes);
app.use('/api', stripeRoutes);
app.use('/api/form', formCustomerRoutes);
app.use('/api/cleaner', cleanerIntakeRoutes);
app.use('/api/livePricing', livePricingRoutes);


// --- HEALTH CHECK ENDPOINT ---
app.get('/health', async (req, res) => {
    try {
        // Check MongoDB connection
        const dbState = mongoose.connection.readyState;
        const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
        
        res.json({
            status: dbState === 1 ? 'healthy' : 'unhealthy',
            database: states[dbState],
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        res.status(500).json({ status: 'error', error: error.message });
    }
});

// --- CRON JOB ---
// Cron jobs are managed separately via PM2 + node-cron (see services/cronJobs.js)
// This is the API server only. The cron service runs in a separate process.
// To run both: npm run dev (uses ecosystem.config.js)
// Or manually: npm start (api only) and npm run cron (cron service only)

// --- GRACEFUL SHUTDOWN ---
// process.on('SIGTERM', async () => {
//     console.log('SIGTERM received, closing MongoDB connection...');
//     await mongoose.connection.close();
//     process.exit(0);
// });

// --- START SERVER ---
if (require.main === module) {
    // Running directly (local dev)
    app.listen(config.PORT, () => {
        console.log(`🚀 Job Offer Backend running on http://localhost:${config.PORT}`);
        console.log(`📊 MongoDB URI: ${config.MONGODB_URI.replace(/\/\/.*:.*@/, '//***:***@')}`); // Hide credentials in logs
        console.log(`🔐 Configured Secret: ${config.SHARED_SECRET.substring(0, 5)}...`);
    });
}

module.exports = app;
