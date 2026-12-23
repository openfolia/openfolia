import { OUTPUT_KINDS, type OutputKind } from './release-output.js';
import {
  ReleaseOutputHandler,
  ReleaseOutputHandlers,
} from './release-output-handler.js';
import {
  defineReleaseOutputs,
  registerReleaseOutputs,
} from './release-output-registry.js';

class Stub extends ReleaseOutputHandler {
  readonly contentType = 'application/octet-stream';
  readonly maxBytes = 1;
  constructor(readonly kind: OutputKind) {
    super();
  }
  async *build(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array();
  }
}

describe('the registered release outputs', () => {
  it('are the kinds in the order the API has always listed them', () => {
    expect(OUTPUT_KINDS).toEqual(['pdf', 'offline-package']);
  });

  it('refuse a kind registered twice, within a group or across two', () => {
    const one = { kind: 'pdf', description: 'A PDF.' };
    expect(() =>
      registerReleaseOutputs([defineReleaseOutputs('manuals', [one, one])]),
    ).toThrow(
      'The release output "pdf" is registered by manuals and by manuals',
    );
    expect(() =>
      registerReleaseOutputs([
        defineReleaseOutputs('manuals', [one]),
        defineReleaseOutputs('preview', [one]),
      ]),
    ).toThrow(
      'The release output "pdf" is registered by manuals and by preview',
    );
  });
});

describe('ReleaseOutputHandlers', () => {
  it('looks a handler up by the kind it builds', () => {
    const pdf = new Stub('pdf');
    const pkg = new Stub('offline-package');
    const handlers = new ReleaseOutputHandlers([pkg, pdf]);
    expect(handlers.of('pdf')).toBe(pdf);
    expect(handlers.of('offline-package')).toBe(pkg);
  });

  it('refuses at load a kind without a handler, two for one kind, and a kind nobody registers', () => {
    expect(() => new ReleaseOutputHandlers([new Stub('pdf')])).toThrow(
      'No release output handler for offline-package',
    );
    expect(
      () =>
        new ReleaseOutputHandlers([
          new Stub('pdf'),
          new Stub('pdf'),
          new Stub('offline-package'),
        ]),
    ).toThrow('Two release output handlers for pdf');
    expect(
      () =>
        new ReleaseOutputHandlers([
          new Stub('pdf'),
          new Stub('offline-package'),
          new Stub('html' as OutputKind),
        ]),
    ).toThrow(
      'A release output handler for html, which no component registers',
    );
  });

  it('takes the same handler found twice once, loads once, and answers nothing before', () => {
    const pdf = new Stub('pdf');
    const pkg = new Stub('offline-package');
    const handlers = new ReleaseOutputHandlers();
    expect(() => handlers.of('pdf')).toThrow('have not been loaded');
    handlers.load([pdf, pdf, pkg]);
    expect(handlers.of('pdf')).toBe(pdf);
    expect(() => handlers.load([pdf, pkg])).toThrow('loaded already');
  });

  it('reads a handler’s kind once, as it loads', () => {
    const pdf = new Stub('pdf');
    const handlers = new ReleaseOutputHandlers([
      pdf,
      new Stub('offline-package'),
    ]);
    // What it says later changes nothing.
    (pdf as { kind: OutputKind }).kind = 'offline-package';
    expect(handlers.of('pdf')).toBe(pdf);
  });
});
