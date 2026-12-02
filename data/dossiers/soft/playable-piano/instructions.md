# PlayablePiano

# When to use
Choose this block when the customer wants a playable piano with sound on a web page.
For a piano catalog or storefront, use it only if the customer also asks visitors to play an instrument on the site.

# How to integrate
Import `PlayablePiano` from `@/components/playable-piano`. Render it in the section the customer asked for. The surrounding page controls title, layout and typography. The component has optional Swedish `label` and `instructions` with useful defaults. No audio files, credentials or extra packages are required.

# UX rules
Use native buttons for tap, mouse, Enter and Space. Leave letter shortcuts scoped to the piano and start audio on visitor input.

# Avoid
Do not add autoplay, generated audio files or a global keydown listener.

# Verification
Play at least two distinct notes before declaring the feature complete. Test a click, a touch tap and a keyboard shortcut while focus is in the piano. Test Space or Enter on a focused key. Audio must begin on a visitor action. Inline status announces the last note.
