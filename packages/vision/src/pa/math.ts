// Portado de PlanarAlly client/src/core/math.ts e core/id.ts @8b92989 (https://github.com/Kruptein/PlanarAlly).
// MIT, Copyright (c) 2018 Darragh Van Tichelen. Avisos em THIRD_PARTY_NOTICES.md.
// Mudanças: só as funções usadas pelo motor de visão; LocalId vira number.

export type LocalId = number;

export function equalPoint(a: number, b: number, delta = 0.0001): boolean {
    return a - delta < b && a + delta > b;
}

export function equalPoints(a: [number, number], b: [number, number], delta = 0.0001): boolean {
    return equalPoint(a[0], b[0], delta) && equalPoint(a[1], b[1], delta);
}
