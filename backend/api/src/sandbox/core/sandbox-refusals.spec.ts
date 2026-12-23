import { describe, expect, it } from 'vitest';
import { actorWith } from '../../../tests/fakes/actors.js';
import {
  build,
  EVERYTHING,
  expectSandboxRefusal,
  tripwire,
  type ActionClass,
} from '../../../tests/fakes/sandbox-refusal.js';
import { CreateServiceAccountAction } from '../../access/core/actions/create-service-account.action.js';
import { CreateUserAction } from '../../access/core/actions/create-user.action.js';
import { IssueServiceTokenAction } from '../../access/core/actions/service-tokens.action.js';
import { CreateSignInLinkAction } from '../../access/core/actions/sign-in-links.action.js';
import { UploadAssetAction } from '../../assets/core/actions/upload-asset.action.js';
import {
  CreateBackupKeyAction,
  RequestBackupAction,
  UpdateBackupSettingsAction,
} from '../../backups/core/actions/manage-backups.action.js';
import { UploadBrandingImageAction } from '../../branding/core/actions/upload-branding-image.action.js';
import { SaveWorkingCopyAction } from '../../change-sets/core/actions/save-working-copy.action.js';
import { SendTestMailAction } from '../../mail/core/actions/mail-settings.actions.js';
import {
  ApplyTranslationImportAction,
  ValidateTranslationImportAction,
} from '../../translations/core/actions/translation-imports.action.js';
import {
  CreateWebhookAction,
  RotateWebhookSecretAction,
  UpdateWebhookAction,
} from '../../webhooks/core/actions/manage-webhooks.action.js';
import {
  RetryWebhookDeliveryAction,
  TestWebhookAction,
} from '../../webhooks/core/actions/test-webhook.action.js';
import type { SandboxRefusal } from './sandbox.js';

const REFUSED: readonly (readonly [ActionClass, SandboxRefusal, object?])[] = [
  [CreateUserAction, 'users'],
  [CreateServiceAccountAction, 'service-accounts'],
  [IssueServiceTokenAction, 'tokens'],
  [CreateSignInLinkAction, 'invitations'],
  [UploadAssetAction, 'uploads'],
  [UploadBrandingImageAction, 'uploads'],
  [ValidateTranslationImportAction, 'imports'],
  [ApplyTranslationImportAction, 'imports'],
  [CreateWebhookAction, 'webhooks'],
  [UpdateWebhookAction, 'webhooks'],
  [RotateWebhookSecretAction, 'webhooks'],
  [TestWebhookAction, 'webhooks'],
  [RetryWebhookDeliveryAction, 'webhooks'],
  [SendTestMailAction, 'mail'],
  [UpdateBackupSettingsAction, 'backups'],
  [CreateBackupKeyAction, 'backups'],
  [RequestBackupAction, 'backups'],
  [
    SaveWorkingCopyAction,
    'templates',
    {
      changeSetId: 'cs-1',
      subject: { type: 'template', templateId: 'own', path: 'main.typ' },
      content: { text: '#set page(width: 1cm)' },
      version: 0,
    },
  ],
];

describe('a public sandbox refuses (#826)', () => {
  it.each(
    REFUSED.map(
      ([Action, what, input]) => [Action.name, Action, what, input] as const,
    ),
  )(
    '%s: 403 sandbox-not-allowed before touching anything',
    async (_name, Action, what, input) => {
      await expectSandboxRefusal(Action, what, input);
    },
  );

  it('each only once the actor may do it: without the permission, the permission’s 403', async () => {
    const touched: string[] = [];
    const action = build(CreateUserAction, touched);
    await expect(
      action.handle({ actor: actorWith(['content.read']) } as never),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('off, the same actions run on (to their dependencies)', async () => {
    const touched: string[] = [];
    const deps = Array.from({ length: CreateUserAction.length }, (_, i) =>
      tripwire(touched, `dep${i}`),
    );
    const action = new CreateUserAction(
      ...(deps as never as [never, never, never]),
    );
    await action
      .handle({
        actor: EVERYTHING,
        user: { id: 'u', name: 'U', email: null },
        roleIds: [],
      })
      .catch(() => undefined);
    expect(touched.length).toBeGreaterThan(0);
  });
});
