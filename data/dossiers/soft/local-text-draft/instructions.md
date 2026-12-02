# When to use

Choose this for a small low-sensitivity notes field that must survive a reload on the same device.

# How to integrate

Use this component only for low-sensitivity text that the customer wants to keep locally. Pass a stable `draftKey` that identifies the workspace and surface. For authenticated shared workspaces, include a per-user identifier in the key or use the application's server storage. Never use the block for passwords, confidential records, account data or cross-device synchronization. Keep the source of a draft explicit and let the visitor remove it.

```tsx
<LocalTextDraft draftKey="project-plan-notes" label="Planeringsanteckning" />
```

# UX rules

Use a descriptive field label and keep save and remove actions visible. Report browser storage failures.

# Avoid

Keep regulated, shared or secret records in the appropriate server storage. Avoid generic draft keys across forms or workspaces.

# Verification

Type a draft, save and reload. Delete the draft, reload, and confirm the field is empty.
