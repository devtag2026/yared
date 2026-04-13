/**
 * One-time script: creates a test Stripe product + price using STRIPE_SECRET_KEY.
 * Run: node scripts/create-stripe-test-product.js
 * Then add the printed STRIPE_PRICE_ID to your .env
 */
require('dotenv').config();
const Stripe = require('stripe');

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
if (!STRIPE_SECRET_KEY) {
  console.error('Missing STRIPE_SECRET_KEY in .env');
  process.exit(1);
}

const stripe = new Stripe(STRIPE_SECRET_KEY);

async function run() {
  try {
    // 1. Create a test product
    const product = await stripe.products.create({
      name: 'Cleaning Quote - Test',
      description: 'Test product for customer form checkout',
    });
    console.log('Created product:', product.id, product.name);

    // 2. Create a one-time price (£10.00 = 1000 pence; use 1000 cents for USD)
    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: 1000, // 10.00 in smallest unit (pence/cents)
      currency: 'gbp',
    });
    console.log('Created price:', price.id, price.unit_amount / 100, price.currency.toUpperCase());

    console.log('\n--- Add this to your .env ---');
    console.log('STRIPE_PRICE_ID=' + price.id);
    console.log('---');
  } catch (err) {
    console.error('Stripe error:', err.message);
    process.exit(1);
  }
}

run();
