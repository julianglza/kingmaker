import { describe, expect, it } from 'vitest';
import { decodeEnsAddress, dnsName, encodeEnsResolve, keccak256, namehash } from '../src/lib/evm';

const text = (s: string) => new TextEncoder().encode(s);
const word = (hex: string) => hex.padStart(64, '0');

describe('keccak256', () => {
  it('matches the published answers', () => {
    expect(keccak256(new Uint8Array(0))).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
    expect(keccak256(text('abc'))).toBe('4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
    // The signature every ERC-20 transfer is filed under.
    expect(keccak256(text('Transfer(address,address,uint256)'))).toBe('ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
  });
});

describe('ENS names', () => {
  it('hashes a name the way ENS does', () => {
    expect(namehash('eth')).toBe('93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
    expect(namehash('vitalik.eth')).toBe('ee6c4522aab0003e8d14cd40a6af439055fd2577951148c14b6cea9a53475835');
  });

  it('writes a name as length-prefixed labels', () => {
    expect(dnsName('vitalik.eth')).toBe('07766974616c696b0365746800');
  });

  it('asks the resolver for the address of the name', () => {
    const call = encodeEnsResolve('vitalik.eth');
    expect(call.startsWith('0x9061b923')).toBe(true);
    const args = call.slice(10);
    expect(args.length % 64).toBe(0);
    // Two byte strings: the name at 0x40, the question after it.
    expect(args.slice(0, 128)).toBe(word('40') + word('80'));
    expect(args.slice(128, 256)).toBe(word('d') + '07766974616c696b0365746800'.padEnd(64, '0'));
    expect(args.slice(256, 320)).toBe(word('24'));
    expect(args.slice(320)).toBe(('3b3b57de' + namehash('vitalik.eth')).padEnd(128, '0'));
  });

  const answer = (inner: string) => '0x' + word('40') + word('231b0ee14048e9dccd1d247744d114a4eb5e8e63') + word((inner.length / 2).toString(16)) + inner;

  it('reads the address out of the answer', () => {
    expect(decodeEnsAddress(answer(word('d8da6bf26964af9d7eed9e03e53415d37aa96045')))).toBe('0xd8da6bf26964af9d7eed9e03e53415d37aa96045');
  });

  it('takes an empty, zero or malformed answer as no address', () => {
    expect(decodeEnsAddress(answer(word('0')))).toBeNull();
    expect(decodeEnsAddress(answer(''))).toBeNull();
    expect(decodeEnsAddress(answer(word('1') + word('2')))).toBeNull();
    expect(decodeEnsAddress('0x')).toBeNull();
    expect(decodeEnsAddress('not hex at all')).toBeNull();
  });
});
