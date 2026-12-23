/** The refusal a lowering throws: `message` the code, `detail` what it met. */
export class LoweringRefusal extends Error {
  constructor(code, detail) {
    super(code)
    this.detail = detail
  }
}
