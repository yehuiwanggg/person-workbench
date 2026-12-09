export class GatewayError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'GatewayError'
    this.status = Number.isSafeInteger(status) ? status : 500
    this.code = typeof code === 'string' && code !== '' ? code : 'internal_error'
  }
}
