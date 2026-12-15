import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveOutletNameFromUser,
  deriveUserDisplayName,
  isGenericOutletName,
  resolveOutletName,
} from '../src/lib/identity.ts';

test('deriveUserDisplayName uses displayName first and formats email local-part otherwise', () => {
  assert.equal(
    deriveUserDisplayName({ displayName: 'Aarav Traders', email: 'aarav@example.com' }),
    'Aarav Traders',
  );
  assert.equal(
    deriveUserDisplayName({ displayName: '', email: 'rohan.mehta99@gmail.com' }),
    'Rohan Mehta',
  );
  assert.equal(deriveUserDisplayName(null), 'Merchant');
});

test('deriveOutletNameFromUser derives outlet names from login details without hardcoded strings', () => {
  assert.equal(
    deriveOutletNameFromUser({ displayName: 'Kavya Nair', email: 'kavya@example.com' }),
    "Kavya Nair's Outlet",
  );
  assert.equal(
    deriveOutletNameFromUser({ displayName: 'Lakshmi Electronics', email: 'shop@example.com' }),
    'Lakshmi Electronics',
  );
  assert.equal(
    deriveOutletNameFromUser({ displayName: null, email: 'anil_enterprise@gmail.com' }),
    "Anil Enterprise's Outlet",
  );
});

test('resolveOutletName prefers custom storeName and falls back to login-derived outlet for generic values', () => {
  assert.equal(
    resolveOutletName(
      { storeName: 'My Custom Showroom' },
      { displayName: 'Kavya Nair', email: 'kavya@example.com' },
    ),
    'My Custom Showroom',
  );
  assert.equal(
    resolveOutletName(
      { storeName: 'PayBack Voice Store' },
      { displayName: 'Kavya Nair', email: 'kavya@example.com' },
    ),
    "Kavya Nair's Outlet",
  );
  assert.equal(isGenericOutletName('Our Store'), true);
  assert.equal(isGenericOutletName('My Custom Showroom'), false);
});
