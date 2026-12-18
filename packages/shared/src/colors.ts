/** Cor estável por usuário (pings, réguas). Ângulo áureo espalha bem os tons. */
export function userColor(userId: number): string {
  const hue = (userId * 137.508) % 360;
  return `hsl(${hue.toFixed(0)} 80% 55%)`;
}
