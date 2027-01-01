import { declines } from '../../decline.js'

// The cy-jsvmp frontend's one refusal owner.
export const { decline, requireValue, unwrap, accepted, refused } =
  declines('cy-jsvmp')
