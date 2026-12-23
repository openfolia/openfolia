import { mediaExtension } from './media-extension.js';

describe('mediaExtension', () => {
  it('names a media file by its stored type, .bin for a type not listed', () => {
    expect(mediaExtension('image/png')).toBe('.png');
    expect(mediaExtension('constructor')).toBe('.bin');
  });
});
