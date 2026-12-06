import { z } from "zod/v4";

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u);

// The Swedish pilot accepts Swedish holder details in Loopia's documented format.
export const registrantSchema = z.object({
  firstname: text(80),
  lastname: text(80),
  company: z
    .string()
    .trim()
    .max(120)
    .regex(/^[^\p{Cc}]*$/u),
  orgno: z
    .string()
    .trim()
    .regex(/^\d{6}-\d{4}$/),
  street: text(140),
  zip: z
    .string()
    .trim()
    .regex(/^\d{3} ?\d{2}$/),
  city: text(80),
  email: z.email().max(254),
  phone: z
    .string()
    .trim()
    .regex(/^0\d{1,3}-\d{4,10}$/),
  acceptedTerms: z.literal(true),
});

export type Registrant = z.infer<typeof registrantSchema>;
