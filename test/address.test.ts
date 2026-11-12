import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base58Decode, checkAddress } from '../src/address.ts';

test('accepts every address kind seen on mainnet', () => {
  assert.equal(checkAddress('tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM'), 'tz1');
  assert.equal(checkAddress('tz2Hd2TGK3sALa5mA9JZD4v5WsmvVPjW1Hy9'), 'tz2');
  assert.equal(checkAddress('tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N'), 'tz3');
  assert.equal(checkAddress('KT1XRPEPXbZK25r3Htzp2o1x7xdMMmfocKNW'), 'KT1');
  assert.equal(checkAddress('tz1burnburnburnburnburnburnburjAYjjX'), 'tz1');
});

test('a one-character typo fails the checksum', () => {
  assert.throws(() => checkAddress('tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaN'), /checksum/);
});

test('rejects other strings with a reason', () => {
  assert.throws(() => checkAddress('0x00dC04a4'), /not a Tezos address/);
  assert.throws(() => checkAddress('tz1MNbBSJatXkjLHU3L1LR2Tpxsn4Pwimoa'), /wrong length|checksum/);
  assert.throws(() => checkAddress('tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaO'), /not base58/);
  // A valid tz1 with its kind relabelled: right length, wrong bytes
  assert.throws(() => checkAddress('tz9MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM'), /not a Tezos address/);
});

test('base58 keeps leading zero bytes', () => {
  assert.deepEqual([...base58Decode('11')], [0, 0]);
  assert.deepEqual([...base58Decode('2')], [1]);
  assert.deepEqual([...base58Decode('z')], [57]);
});
