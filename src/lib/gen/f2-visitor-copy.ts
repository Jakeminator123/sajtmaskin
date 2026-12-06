/**
 * Visitor-facing payment copy the F2 / design prompt prescribes (H02).
 *
 * A design version stays publishable, so real visitors read this text: it
 * never names the builder ("demo", "Bygg integrationer", "integrationsbygget")
 * and never claims a purchase went through. The F2 contract
 * (`renderF2ContractBlock`) and the F2 capability hint (`buildCapabilityHints`)
 * land in the same design prompt, so both render this one fragment and cannot
 * give the model two different checkout texts.
 */
export const F2_PAYMENT_MOCK_SURFACE =
  'a `<Button>Betala</Button>` that opens a `<Dialog>` saying "Betalningen är inte kopplad ännu, så inget köp genomförs."';
