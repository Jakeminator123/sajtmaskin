# ReadingProgress

# When to use
Choose this block for a long article where the visitor benefits from seeing their position in the text.

# How to integrate
Import `ReadingProgress` from `@/components/reading-progress`. Pass `articleId` pointing to the id of the real article element. Mount once per article in a suitable top area. Supply a customer-language label when needed. The article itself owns the reading length. Keep navigation, comments and related posts outside the measured element.

# UX rules
Use a contrasting native meter with a text percentage. Include a localized accessible label.

# Avoid
Do not bind progress to the whole page when only one article is measured.

# Verification
The meter begins at zero, advances as the page scrolls through the article and reaches 100 when its end comes into view. Resizing and images that load later must recalculate the same extent. Preserve the native progress element and reduced-motion behavior.
