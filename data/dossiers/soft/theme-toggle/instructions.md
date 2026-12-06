# When to use

Use this dossier only when the customer explicitly asks for a light/dark (or "dark mode", "mörkt läge", "temaväxlare") switch. A site without the request ships in one theme and must not get this dossier.

Best fit:

- A site where the visitor should choose between light and dark appearance.
- A site that should follow the visitor's operating-system setting AND let them override it.

Do not use it for:

- A site that is simply dark by design (set the dark tokens as the default instead).
- Changing brand colours or fonts (that is design, not a theme switch).

# How to integrate

`next-themes` is already part of the project baseline; do not add it again. Create exactly these files and wire them as shown.

1. `components/theme-provider.tsx` and `components/theme-toggle.tsx` from this dossier.
2. In `app/layout.tsx` add `suppressHydrationWarning` on `<html>` and wrap `{children}` once:

```tsx
import { ThemeProvider } from "@/components/theme-provider";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv" suppressHydrationWarning>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
```

3. Put `<ThemeToggle />` in the site header (and in the mobile menu if one exists):

```tsx
import { ThemeToggle } from "@/components/theme-toggle";
```

4. `app/globals.css` must define the colour tokens for `.dark`. If the scaffold only has light tokens, add a `.dark { ... }` block that overrides the same CSS variables with accessible dark values (text contrast at least 4.5:1).

# UX rules

- Default is the visitor's system preference; an explicit click is stored by next-themes.
- The button has a Swedish `aria-label` that names the action ("Byt till mörkt tema" / "Byt till ljust tema").
- Use theme tokens (`bg-background`, `text-foreground`, `border-border`) everywhere so both themes work. Check images and logos on both backgrounds.

# Avoid

- Do not wrap the app in more than one provider and do not add a second theme library.
- Do not read `localStorage` or `matchMedia` yourself; `useTheme()` owns that.
- Do not hard-code `bg-white`/`text-black` in components; they break the dark theme.
- Do not render different markup for the toggle on the server and the client beyond the built-in mounted guard (hydration mismatch).
- Do not add a theme switch the customer did not ask for.

# Verification

- Toggle in the header switches the page between light and dark without a reload.
- Reload keeps the choice; a first visit follows the system setting.
- No flash of the wrong theme on load and no hydration warning in the console.
- `<html>` has `suppressHydrationWarning` and the `dark` class appears on it in dark mode.
