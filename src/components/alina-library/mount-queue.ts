/**
 * Who may mount a heavy preview frame right now. A frame asks when it scrolls
 * into view; at most `max` are mounting at once, the rest wait in order, and a
 * frame that has settled (ready or failed) stays mounted and frees its slot. A
 * frame that goes away (`release`) frees its slot and its place in the line.
 */

export interface MountQueueState {
  mounting: string[];
  queue: string[];
  settled: string[];
}

export type MountQueueAction =
  | { type: "visible"; id: string }
  | { type: "settled"; id: string }
  | { type: "release"; id: string }
  | { type: "reset" };

export const EMPTY_MOUNT_QUEUE: MountQueueState = { mounting: [], queue: [], settled: [] };

export function mountQueueReducer(max: number) {
  return (state: MountQueueState, action: MountQueueAction): MountQueueState => {
    switch (action.type) {
      case "release": {
        const { id } = action;
        if (!state.mounting.includes(id) && !state.queue.includes(id) && !state.settled.includes(id)) return state;
        const mounting = state.mounting.filter((m) => m !== id);
        const queue = state.queue.filter((q) => q !== id);
        while (mounting.length < max && queue.length) mounting.push(queue.shift() as string);
        // Forgotten as settled too: when it comes back it waits its turn like any other frame.
        return { mounting, queue, settled: state.settled.filter((s) => s !== id) };
      }
      case "visible": {
        const { id } = action;
        if (state.settled.includes(id) || state.mounting.includes(id) || state.queue.includes(id)) return state;
        return state.mounting.length < max
          ? { ...state, mounting: [...state.mounting, id] }
          : { ...state, queue: [...state.queue, id] };
      }
      case "settled": {
        const { id } = action;
        if (state.settled.includes(id)) return state;
        const mounting = state.mounting.filter((m) => m !== id);
        const queue = state.queue.filter((q) => q !== id);
        while (mounting.length < max && queue.length) mounting.push(queue.shift() as string);
        return { mounting, queue, settled: [...state.settled, id] };
      }
      case "reset":
        return EMPTY_MOUNT_QUEUE;
      default:
        return state;
    }
  };
}

export function mayMount(state: MountQueueState, id: string): boolean {
  return state.mounting.includes(id) || state.settled.includes(id);
}
