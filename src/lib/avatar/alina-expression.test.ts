import { expect, it } from "vitest";
import { requestedAlinaExpression } from "./alina-expression";

it.each([
  ["Kan du se glad ut?", "glad"],
  ["Alina, visa hur du ser ut när du är arg.", "arg"],
  ["Spela imponerad!", "imponerad"],
  ["Skulle du kunna visa mig hur du ser ut när du är förvirrad?", "forvirrad"],
])("tolkar en direkt instruktion till Alina: %s", (text, expected) => {
  expect(requestedAlinaExpression(text)).toBe(expected);
});

it.each([undefined, "Jag är arg", "Se inte glad ut", "Skriv ”se glad ut” på sidan",
  "Gör loggan glad", "Kan du se glad ut och lägga till priser?"])("bevarar annan samtalsavsikt: %s", (text) => {
  expect(requestedAlinaExpression(text)).toBeUndefined();
});
