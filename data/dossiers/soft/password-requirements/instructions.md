# When to use

Choose this when a registration form needs visible guidance based on its real password rules.

# How to integrate

Mount `PasswordRequirements` next to the existing signup password field and pass its current state. Give the list a unique `id` and reference it from the password input via `aria-describedby`. Pass the same minimum and requirements as the form and real provider. If the provider only requires a minimum length, leave the number and symbol rules off. Keep the existing server and provider enforcement. Do not mount this list in login, display passwords, store them, or send them anywhere from this component.

```tsx
<input type="password" aria-describedby="signup-password-rules" value={password} onChange={(event) => setPassword(event.currentTarget.value)} />
<PasswordRequirements id="signup-password-rules" password={password} minimumLength={12} />
```

# UX rules

Keep the list beside the field and associate it with the password input. Show plain text for every rule.

# Avoid

Keep passwords in the existing form scope. Avoid new persistence, providers and unconditional composition rules.

# Verification

Check an empty, incomplete and valid value. Verify registration still defers submission and validation to the existing form.
