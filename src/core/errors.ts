/** Typed failures so the UI shows an honest limitation instead of fake success. */

export class ValidationError extends Error {
  readonly code = 'validation'
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

export class ApprovalRequiredError extends Error {
  readonly code = 'approval-required'
  constructor(public readonly requestId: string, message = 'Approval is required before this action can run.') {
    super(message)
    this.name = 'ApprovalRequiredError'
  }
}

export class PermissionError extends Error {
  readonly code = 'permission'
  constructor(message: string) {
    super(message)
    this.name = 'PermissionError'
  }
}

export class NotFoundError extends Error {
  readonly code = 'not-found'
  constructor(message: string) {
    super(message)
    this.name = 'NotFoundError'
  }
}

export class UnsupportedError extends Error {
  readonly code = 'unsupported'
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedError'
  }
}
