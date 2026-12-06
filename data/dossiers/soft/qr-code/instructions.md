# When to use

Use this dossier when the customer asks for a QR code that visitors scan with a phone: a link to the menu, the booking page, a review page, a payment page the customer already has, or contact details.

Do not use it for:

- Decoration. A QR code must lead somewhere the customer named.
- Links the customer has not supplied. Never invent a destination, a payment link or a phone number.
- Payment flows that need a provider (use the payment dossier in the Integrations step).

# How to integrate

Add `components/qr-code.tsx` from this dossier; the package `qrcode.react` is added through the dossier dependency, nothing else is needed.

```tsx
import { QrCode } from "@/components/qr-code";

<QrCode value="https://exempel.se/meny" label="Skanna för att öppna menyn" />
```

- `value` is the exact link or text from the customer. Use an absolute `https://` URL for links.
- `label` says where the code leads. It is the caption and the accessible name.
- Place the code where a visitor would expect it (contact section, footer, a "Boka" or "Meny" section). One code per destination.
- The code is generated in the visitor's browser. No request is sent anywhere.

# UX rules

- Keep the white plate and the black code. Brand colours or a dark background make many cameras fail.
- Minimum rendered size is 160 px; the default is 192 px. Do not shrink it to fit a narrow column.
- Keep `showLink` on for URLs: a visitor on the same phone cannot scan its own screen and needs the link.
- Do not place text, a logo or an icon on top of the code.

# Avoid

- Do not encode secrets, tokens, personal identity numbers or anything the customer did not ask to publish.
- Do not build the destination from visitor input.
- Do not import `qrcode.react` anywhere else; use the wrapper so contrast and the fallback link stay consistent.
- Do not replace the SVG with an image from an external QR service.

# Verification

- The code renders as an SVG on a white plate in both light and dark theme.
- The caption shows the label, and a URL value is also shown as a working link.
- Scanning the code with a phone opens exactly the `value`.
