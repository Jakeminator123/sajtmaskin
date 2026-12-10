export class ImageGenerationError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 422 | 423 | 502 | 503) {
    super(message);
    this.name = "ImageGenerationError";
  }
}
