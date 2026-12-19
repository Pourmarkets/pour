import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  formatBps,
  formatCompactUsd,
  formatCountdown,
  formatDaysHours,
  formatHypeFromWei,
  formatTokenAmount,
  formatUsd,
  shortenAddress,
  splitVanityAddress,
} from '@/lib/format';

describe('deterministic en-US formatters', () => {
  it('formats USD values deterministically across integer, standard, and micro-price ranges', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd('1234.5')).toBe('$1,234.50');
    expect(formatUsd('0.00125')).toBe('$0.00125');
    expect(formatUsd('0.00000285')).toBe('$0.00000285');
    expect(formatUsd('0.00000303')).toBe('$0.00000303');
    expect(formatUsd('12.3456', 2)).toBe('$12.35');
    expect(formatUsd('not-a-number')).toBe('$0.00');
  });

  it('formats compact USD values cleanly', () => {
    expect(formatCompactUsd('0')).toBe('$0.00');
    expect(formatCompactUsd('450.5')).toBe('$450.50');
    expect(formatCompactUsd('14250.75')).toBe('$14.25K');
    expect(formatCompactUsd('1250000')).toBe('$1.25M');
  });

  it('formats HYPE from wei and arbitrary ERC-20 token amounts without float precision drift', () => {
    expect(formatHypeFromWei('0')).toBe('0');
    expect(formatHypeFromWei(1500000000000000000n)).toBe('1.5');
    expect(formatHypeFromWei('1234567890000000000000')).toBe('1,234.5678');
    expect(formatHypeFromWei('5500000000000000', 1)).toBe('0.0055');
    expect(formatHypeFromWei('1000000000000', 1)).toBe('<0.0001');
    expect(formatHypeFromWei('invalid')).toBe('0');

    expect(formatTokenAmount('2500000', 6)).toBe('2.5');
    expect(formatTokenAmount(1000000000000000000000000n, 18)).toBe('1,000,000');
  });

  it('formats basis points as percentages', () => {
    expect(formatBps(40)).toBe('0.40%');
    expect(formatBps(200)).toBe('2.00%');
    expect(formatBps(9900n)).toBe('99.00%');
  });

  it('shortens addresses and splits 0x...901d vanity suffixes cleanly', () => {
    const vanity = getAddress('0x100000000000000000000000000000000000901d');
    const suffix = vanity.slice(-4);
    expect(suffix.toLowerCase()).toBe('901d');
    expect(shortenAddress(vanity)).toBe(`0x1000...${suffix}`);
    expect(splitVanityAddress(vanity)).toEqual({
      prefix: vanity.slice(0, -4),
      suffix,
      isVanity: true,
    });

    const regular = '0x2222222222222222222222222222222222222222';
    expect(splitVanityAddress(regular)).toEqual({
      prefix: regular,
      suffix: '',
      isVanity: false,
    });
  });

  it('formats HH:MM:SS countdowns and days/hours expiry labels', () => {
    expect(formatCountdown(0)).toBe('00:00:00');
    expect(formatCountdown(-5)).toBe('00:00:00');
    expect(formatCountdown(3661)).toBe('01:01:01');
    expect(formatCountdown(86399)).toBe('23:59:59');

    expect(formatDaysHours(0)).toBe('0m');
    expect(formatDaysHours(2700)).toBe('45m');
    expect(formatDaysHours(7500)).toBe('2h 5m');
    expect(formatDaysHours(90000)).toBe('1d 1h');
    expect(formatDaysHours(5184000)).toBe('60d 0h');
  });
});
