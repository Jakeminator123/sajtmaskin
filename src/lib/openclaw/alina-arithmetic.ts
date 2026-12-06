/**
 * Answer only complete requests for one elementary operation on small integers.
 * Explanations, project prices, ambiguous notation and approximations go to the agent.
 */
export function alinaArithmeticAnswer(text: string): string | null {
  const expression = /^(?:(?:vad (?:är|blir)|hur (?:mycket|många) (?:är|blir)|räkna ut)\s+)?([−-]?\d{1,6})\s*([+−×*/÷-])\s*([−-]?\d{1,6})\s*[?!.]?\s*$/iu.exec(text.trim());
  if (!expression) return null;
  const left = Number(expression[1].replace("−", "-"));
  const right = Number(expression[3].replace("−", "-"));
  let value: number;
  switch (expression[2]) {
    case "+": value = left + right; break;
    case "-": case "−": value = left - right; break;
    case "*": case "×": value = left * right; break;
    default:
      if (!right || left % right !== 0) return null;
      value = left / right;
  }
  return "Det blir " + String(value) + ".";
}
