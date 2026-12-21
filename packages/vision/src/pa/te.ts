// Portado de PlanarAlly client/src/game/vision/te.ts @8b92989 (https://github.com/Kruptein/PlanarAlly).
// MIT, Copyright (c) 2018 Darragh Van Tichelen; derivado do CGAL Triangulation_2/TDS_2
// (Copyright (c) 1997-2010 INRIA Sophia-Antipolis, GPL-3.0-or-later). Avisos em THIRD_PARTY_NOTICES.md.
// Mudanças: recebe o CDT direto (sem visionState, o que quebra o import circular com state.ts);
// sem desenho de debug e sem o modo "behind" (behindPatches).

import type { CDT, Edge } from "./cdt.js";
import { Sign } from "./tds.js";
import type { Point, Triangle } from "./tds.js";
import { ccw, cw, orientation } from "./triag.js";

/**
 * Computes the visibility polygon for a given point (q).
 *
 * It returns the main vision polygon that is derived from following the triangulation and all of its constraints.
 */
export function computeVisibility(Q: Point, cdt: CDT, maxRange?: number): Point[] {
    const rawOutput: Point[] = [];
    const triangle = cdt.locate(Q, null).loc;
    if (triangle === null) {
        return [];
    }

    // Iterate over the 3 triangle edges.
    // This will recurse further using expandEdge for each edge, but that logic runs on the assumption that we enter the triangle from a particular edge.
    // Because we always start in a triangle where we need to cover all edged, we have to handle that case separately here.
    for (let i = 0; i < 3; i++) {
        const nextI = (i + 1) % 3;
        const prevI = (i + 2) % 3;
        const vNext = triangle.vertices[nextI]!;
        const vPrev = triangle.vertices[prevI]!;
        rawOutput.push(vNext.point!);

        // We can always recurse further if the edge is not constrained.
        if (!triangle.isConstrained(i)) {
            expandEdge(Q, vPrev.point!, vNext.point!, triangle, i, rawOutput);
        }
    }

    if (maxRange !== undefined) {
        const rSq = maxRange * maxRange;
        for (let i = 0; i < rawOutput.length; i++) {
            const p = rawOutput[i]!;
            const dx = p[0] - Q[0];
            const dy = p[1] - Q[1];
            const dSq = dx * dx + dy * dy;
            if (dSq > rSq) {
                const scale = maxRange / Math.sqrt(dSq);
                rawOutput[i] = [Q[0] + dx * scale, Q[1] + dy * scale];
            }
        }
    }

    return rawOutput;
}

/**
 * Expand (recursively) through the triangle `fh`'s edge as indicated by `index`.
 *
 * Left and right are usually the same as the edge's points, but can also sometimes not match due to a narrower vision angle being enforced by earlier recursions.
 * It should be noted that `left` and `right` are interpreted from the point of view of the neighbouring triangle, we're entering.
 */
function expandEdge(q: Point, left: Point, right: Point, fh: Triangle, index: number, rawOutput: Point[]): void {
    const nfh = fh.neighbours[index]!;
    const nIndex = nfh.indexT(fh);
    const rIndex = ccw(nIndex);
    const lIndex = cw(nIndex);
    const nvh = nfh.vertices[nIndex]!;
    const rvh = nfh.vertices[lIndex]!;
    const lvh = nfh.vertices[rIndex]!;

    const re: Edge = [nfh, rIndex];
    const le: Edge = [nfh, lIndex];

    const ro = orientation(q, right, nvh.point!);
    const lo = orientation(q, left, nvh.point!);

    // Check if we should enter the right edge
    if (ro === Sign.COUNTERCLOCKWISE) {
        if (re[0].isConstrained(re[1])) {
            // When dealing with a constrained edge, there are 2 cases where the full edge is not visible
            // In these cases we need to add the relevant intersection point to the path.
            if (right !== rvh.point!) rawOutput.push(raySegIntersection(q, right, nvh.point!, rvh.point!));
            if (lo === Sign.COUNTERCLOCKWISE) rawOutput.push(raySegIntersection(q, left, nvh.point!, rvh.point!));
        } else if (lo === Sign.COUNTERCLOCKWISE) {
            expandEdge(q, left, right, nfh, rIndex, rawOutput);
        } else {
            expandEdge(q, nvh.point!, right, nfh, rIndex, rawOutput);
        }
    }

    if (ro !== Sign.CLOCKWISE && lo !== Sign.COUNTERCLOCKWISE) {
        rawOutput.push(nvh.point!);
    }

    // Same logic for the left edge.
    if (lo === Sign.CLOCKWISE) {
        if (le[0].isConstrained(le[1])) {
            if (ro === Sign.CLOCKWISE) rawOutput.push(raySegIntersection(q, right, nvh.point!, lvh.point!));
            if (left !== lvh.point!) rawOutput.push(raySegIntersection(q, left, nvh.point!, lvh.point!));
        } else if (ro === Sign.CLOCKWISE) {
            expandEdge(q, left, right, nfh, lIndex, rawOutput);
        } else {
            expandEdge(q, left, nvh.point!, nfh, lIndex, rawOutput);
        }
    }
}

function raySegIntersection(q: Point, b: Point, s: Point, t: Point): Point {
    const denominator = (t[1] - s[1]) * (b[0] - q[0]) - (t[0] - s[0]) * (b[1] - q[1]);
    const ua = ((t[0] - s[0]) * (q[1] - s[1]) - (t[1] - s[1]) * (q[0] - s[0])) / denominator;
    const x = q[0] + ua * (b[0] - q[0]);
    const y = q[1] + ua * (b[1] - q[1]);

    return [x, y];
}
