import { laterEnds, successorMap, walkForward } from './graph.js'

// The case bodies of one switch chain: where they end, the members they hold and which body falls
// into which.
export class SwitchBodies {
  constructor(finder, cases, miss, { stops, runs }) {
    this.finder = finder
    this.stops = stops
    this.runs = runs
    this.chainBlocks = new Set([
      ...cases.flatMap(({ testBlockId, runBlockIds, stepBlockIds }) => [
        testBlockId,
        ...runBlockIds,
        ...stepBlockIds,
      ]),
      ...miss.steps,
    ])
    this.entries = [
      ...new Set([
        ...cases.map(({ entryBlockId }) => entryBlockId),
        miss.entry,
      ]),
    ]
  }

  targets(id) {
    return (this.finder.normal.get(id) ?? []).map(({ target }) => target)
  }

  // Members for an end: what the bodies reach before it or a stop. A labeled exit's later ends are
  // stops as well, so the members end at the switch's own end.
  reachedBefore(end, laterEnds = []) {
    const open = (id) =>
      id !== end && !this.stops.has(id) && !laterEnds.includes(id)
    const members = new Set()
    const work = this.entries.filter(open)
    while (work.length) {
      const id = work.pop()
      if (members.has(id)) continue
      members.add(id)
      for (const { target } of this.finder.routes(id))
        if (open(target)) work.push(target)
    }
    return members
  }

  // The members for an end, closed against entry from anywhere but the chain; null when not.
  membersFor(end, laterEnds = []) {
    const members = this.reachedBefore(end, laterEnds)
    const closed = [...members].every(
      (id) =>
        !this.chainBlocks.has(id) &&
        this.finder.predecessors
          .get(id)
          .every((pred) => members.has(pred) || this.chainBlocks.has(pred)),
    )
    return closed ? members : null
  }

  // The switch's end, its members and its labeled later ends; null when the bodies are not closed.
  // The end is the nearest block the bodies leave to: the one leaving the fewest members. With none,
  // every body leaves by a transfer.
  bounds() {
    const everything = this.membersFor(null)
    const candidates = [
      ...new Set([
        ...[...(everything ?? [])].flatMap((id) => this.targets(id)),
        ...this.entries,
      ]),
    ]
    let end = null
    let members = everything
    for (const candidate of candidates) {
      const found = this.membersFor(candidate)
      if (!found || found.has(candidate) || this.inClause(candidate)) continue
      if (end === null || found.size < members.size) {
        end = candidate
        members = found
      }
    }
    if (members === null) return null
    if (end === null) return { end, members, blockEnds: [] }
    return this.labeledBounds(end, members, candidates)
  }

  // Whether `candidate` belongs to a clause rather than after the switch: a clause body goes on to a
  // loop's trailing run (`runs`) past it, so that run may be the code after the switch, and at most
  // one other clause runs into it, as a fallthrough does.
  inClause(candidate) {
    const others = this.entries.filter((entry) => entry !== candidate)
    return (
      others.some((entry) =>
        this.runs.some((run) => this.reaches(entry, run, candidate)),
      ) &&
      others.filter((entry) =>
        this.reaches(
          entry,
          candidate,
          null,
          others.filter((other) => other !== entry),
        ),
      ).length < 2
    )
  }

  // Whether the walk from `entry` reaches `candidate` before `end`, a stop or a block of `avoid`.
  reaches(entry, candidate, end, avoid = []) {
    const seen = new Set()
    const work = [entry]
    while (work.length) {
      const id = work.pop()
      if (id === candidate) return true
      if (
        seen.has(id) ||
        this.stops.has(id) ||
        id === end ||
        avoid.includes(id)
      )
        continue
      seen.add(id)
      work.push(...this.targets(id))
    }
    return false
  }

  // Whether two clause bodies reach `candidate`, neither through another clause's entry: no clause
  // can hold code two of them run without falling into each other, so it follows the switch.
  sharedTail(candidate, end) {
    if (this.entries.includes(candidate)) return false
    const reaching = this.entries.filter((entry) =>
      this.reaches(
        entry,
        candidate,
        end,
        this.entries.filter((other) => other !== entry),
      ),
    )
    return reaching.length > 1
  }

  // A labeled exit past the switch's tail leaves the tail's members open, so the end found first is
  // past the tail. The end is then the nearest block every clause body reaches, or that several
  // share (`sharedTail`), and the blocks a body jumps to past it are later ends, each a labeled
  // block headed by the switch.
  labeledBounds(end, members, candidates) {
    const targets = successorMap(this.finder.normal)
    let blockEnds = []
    for (const candidate of candidates) {
      if (candidate === end || this.stops.has(candidate)) continue
      if (
        !this.entries.every((entry) => this.reaches(entry, candidate, end)) &&
        !this.sharedTail(candidate, end)
      )
        continue
      // What the bodies reach and the end's own walk does not: the code a labeled exit leaves.
      const after = new Set(
        walkForward(candidate, targets, new Set(), this.stops),
      )
      const inside = new Set(
        [...this.reachedBefore(candidate)].filter((id) => !after.has(id)),
      )
      const ends = laterEnds(inside, candidate, targets, this.stops)
      if (!ends.length) continue
      const found = this.membersFor(candidate, ends)
      if (!found || found.has(candidate)) continue
      if (!blockEnds.length || found.size < members.size) {
        end = candidate
        members = found
        blockEnds = ends
      }
    }
    return { end, members, blockEnds }
  }

  // Which entry each body falls into: the one other entry its walk reaches before the end; null
  // when a body reaches several.
  fallsInto(end) {
    const fallsInto = new Map()
    for (const start of this.entries) {
      if (start === end) continue
      const reached = this.entriesReached(start, end)
      if (reached.size > 1) return null
      if (reached.size === 1) fallsInto.set(start, [...reached][0])
    }
    return fallsInto
  }

  // The other entries the clause at `start` reaches before `end` or a stop.
  entriesReached(start, end) {
    const reached = new Set()
    const seen = new Set()
    const work = [start]
    while (work.length) {
      const id = work.pop()
      if (seen.has(id)) continue
      seen.add(id)
      for (const target of this.targets(id)) {
        if (target === end || this.stops.has(target)) continue
        if (this.entries.includes(target) && target !== start)
          reached.add(target)
        else work.push(target)
      }
    }
    return reached
  }
}
