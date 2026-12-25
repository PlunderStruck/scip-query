/** Puts code that cannot part into one unit. */
import { componentNumbers } from '../../analysis/strongly-connected-components.js';
import type { PartUse, SourceUnit } from './code-units.js';

export interface UnitEdge {
  source: number;
  target: number;
}

interface Joined {
  units: SourceUnit[];
  needs: Map<number, PartUse[]>[];
}

export function joined(
  units: readonly SourceUnit[],
  needs: readonly Map<number, PartUse[]>[],
  ties: readonly UnitEdge[],
): Joined {
  const both = ties.flatMap(({ source, target }) => [
    { source, target },
    { source: target, target: source },
  ]);
  const numbers = componentNumbers(units.length, both);
  const whole: Joined = { units: [], needs: [] };
  units.forEach(({ file, parts, stays, within }, at) => {
    const number = numbers[at]!;
    const unit = (whole.units[number] ??= { file, parts: [], stays: false, within: null });
    unit.parts.push(...parts);
    unit.stays ||= stays;
    if (within !== null && numbers[within] !== number) unit.within = numbers[within]!;
    const own = (whole.needs[number] ??= new Map());
    for (const [need, uses] of needs[at]!) {
      const other = numbers[need]!;
      if (other !== number) own.set(other, [...(own.get(other) ?? []), ...uses]);
    }
  });
  return whole;
}
