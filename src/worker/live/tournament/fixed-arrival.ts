// All bounds are D1 milliseconds at the original local receipt, not at reply.
type Bounds = { lower: number; upper: number };
type Samples = {
  common: Bounds; // Intersection of all reads in this group.
  usable?: Bounds; // Only those allowed to narrow the estimate.
};
type ArrivalClock = {
  initial: Bounds;
  extent?: Bounds;
  all?: Samples;
  distinct?: Samples; // Reads that do not contain the entire initial range.
};

export type ArrivalEvidence = {
  clock: ArrivalClock;
  revoked: boolean;
  expires?: number;
  positive?: boolean;
  expired?: boolean;
  denied?: boolean;
};

function intersection(a: Bounds | undefined, b: Bounds): Bounds {
  return a ? { lower: Math.max(a.lower, b.lower), upper: Math.min(a.upper, b.upper) } : b;
}

function envelope(a: Bounds, b: Bounds): Bounds {
  return { lower: Math.min(a.lower, b.lower), upper: Math.max(a.upper, b.upper) };
}

// These reductions commute. A delayed sample can reveal a clock change
// even when it cannot establish the registration or refine the estimate.
export function observeArrival(clock: ArrivalClock, sample: Bounds, mayNarrow: boolean): ArrivalClock {
  const add = (prior?: Samples): Samples => ({
    common: intersection(prior?.common, sample),
    usable: mayNarrow ? intersection(prior?.usable, sample) : prior?.usable,
  });
  const { initial, extent, all, distinct } = clock;
  return {
    initial,
    extent: envelope(extent ?? initial, sample),
    all: add(all),
    distinct: sample.lower <= initial.lower && sample.upper >= initial.upper ? distinct : add(distinct),
  };
}

export function arrivalBounds({ initial, all, extent, distinct }: ArrivalClock): Bounds {
  if (!all || !extent) return initial;
  const { common, usable } = all;
  if (common.lower > common.upper) {
    // A repeat of the initial estimate cannot invalidate an otherwise
    // consistent set of observations of the new clock.
    if (distinct?.usable && distinct.common.lower <= distinct.common.upper) {
      return envelope(initial, distinct.usable);
    }
    return extent;
  }
  // Consistent reads can narrow each other even if the original clock
  // was different. In that case keep the original possibility as well.
  const together = intersection(initial, common);
  if (together.lower > together.upper) return usable ? envelope(initial, usable) : extent;
  return usable ? intersection(initial, usable) : initial;
}

// Facts can arrive out of order until the queue commits this receipt.
// undefined keeps the claim pending and never authorizes delivery.
export function arrivalVerdict(facts: ArrivalEvidence): boolean | undefined {
  const { lower, upper } = arrivalBounds(facts.clock);
  const { expires } = facts;
  if (facts.revoked || (expires !== undefined && lower >= expires)) return false;
  if (facts.positive) return true;
  // A new clock alone cannot restore a registration that was already
  // past its estimated deadline when this input arrived.
  if (expires !== undefined && facts.clock.initial.lower >= expires) return false;
  // The registration lasted until expiry. A later logout cannot tell
  // which side of that boundary the original receipt was on.
  if (facts.expired && expires !== undefined) return upper < expires ? true : undefined;
  if (facts.denied) return false;
}
