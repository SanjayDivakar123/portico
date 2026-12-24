// Payment companies whose card forms may be filled inside a frame. Exact hosts only, from their own documentation; https only.
const PROVIDERS = [
  ['Stripe', /^js\.stripe\.com$/],
  ['Adyen', /^checkoutshopper-(test|live|live-us|live-au|live-apse|live-in|live-nea)\.(cdn\.)?adyen\.com$/],
  ['Braintree', /^assets\.braintreegateway\.com$/],
  ['Square', /^(sandbox\.)?web\.squarecdn\.com$|^(pci-connect|connect)\.squareup(sandbox)?\.com$/],
  ['Checkout.com', /^(js|cdn|checkout-web-components)\.checkout\.com$|^(js|checkout-web-components)\.sandbox\.checkout\.com$/],
];
/** Name of the payment company behind an origin, or null. Looks at the whole host, so js.stripe.com.example.net is nobody. */
export function providerOf(origin) {
  try { const u = new URL(origin); if (u.protocol !== 'https:' || u.port || u.origin !== origin) return null; return PROVIDERS.find(([, re]) => re.test(u.hostname))?.[0] ?? null; } catch { return null; }
}
