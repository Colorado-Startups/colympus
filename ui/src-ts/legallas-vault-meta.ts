// SPDX-License-Identifier: Apache-2.0
// Lightweight static summary of @colorado-startups/startup-legal-templates/checklist BASELINE
// so browser bundles avoid shipping full checklist prose or government filing-fee strings.
// Verified for exact parity against BASELINE in test/legallas-room-wizard.test.ts.

export interface LegallasStarterFolderMeta {
  readonly number: number;
  readonly title: string;
  readonly itemCount: number;
}

export const LEGALLAS_CHECKLIST_ITEM_COUNT = 123;

export const LEGALLAS_STARTER_FOLDERS: readonly LegallasStarterFolderMeta[] = Object.freeze([
  Object.freeze({ number: 1, title: 'Corporate records', itemCount: 10 }),
  Object.freeze({ number: 2, title: 'Founders', itemCount: 4 }),
  Object.freeze({ number: 3, title: 'Capitalization and equity', itemCount: 10 }),
  Object.freeze({ number: 4, title: 'Raise and financings', itemCount: 28 }),
  Object.freeze({ number: 5, title: 'Intellectual property', itemCount: 9 }),
  Object.freeze({ number: 6, title: 'People', itemCount: 3 }),
  Object.freeze({ number: 7, title: 'Customers, vendors and privacy', itemCount: 5 }),
  Object.freeze({ number: 8, title: 'Finance and tax', itemCount: 6 }),
  Object.freeze({ number: 9, title: 'Insurance', itemCount: 3 }),
  Object.freeze({ number: 10, title: 'Disputes and regulators', itemCount: 1 }),
]);
