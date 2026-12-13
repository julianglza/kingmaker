import { describe, expect, it } from 'vitest';
import { renderDocument } from '../src/extract/extract';
import { castOf, cleanDescription, resolveSpeaker, sameName, soundKey, writtenNames, type CastMember } from '../src/extract/speakers';

const member = (name: string, role: CastMember['role'], aliases: string[] = [], handle: string | null = null): CastMember => ({ name, role, aliases, handle });

describe('soundKey and sameName', () => {
  it('meets the spellings captions make of a name', () => {
    expect(soundKey('Kicks')).toBe(soundKey('Kix'));
    expect(soundKey('Razmer')).toBe(soundKey('rasmr'));
    expect(sameName('Kyle Saska', 'Kyle Soska')).toBe(true);
    expect(sameName('Razmer', 'rasmr')).toBe(true);
  });

  it('keeps different names apart', () => {
    expect(sameName('Jonah', 'Avi')).toBe(false);
    expect(sameName('Mert', 'Martin Escobari')).toBe(false);
    expect(sameName('Arthur Hayes', 'Arthur0x')).toBe(false);
  });
});

describe('resolveSpeaker', () => {
  const show = (name: string, cast: CastMember[] = [], title: string | null = null, description: string | null = null) => ({ name, cast, title, description });

  it('puts a misheard host back on the show', () => {
    expect(resolveSpeaker('Razmer', show('rasmr'))).toEqual({ kind: 'show' });
    expect(resolveSpeaker('Razmer', show('rasmr', [member('rasmr', 'show', ['Razmer'], 'rasmr_eth')]))).toEqual({ kind: 'show' });
  });

  it('spells a co-host as the cast does', () => {
    const cast = [member('Easy', 'show'), member('Kix', 'host')];
    expect(resolveSpeaker('Kicks', show('Easy | Not So Easy Money', cast))).toEqual({ kind: 'cast', member: cast[1] });
  });

  it('finds each host of a two-host show by first name or handle', () => {
    const cast = [member('Avi Felman', 'host', ['Avi'], 'AviFelman'), member('Jonah Van Bourg', 'host', ['Jonah'], 'jvb_xyz')];
    expect(resolveSpeaker('Jonah', show('1000x', cast))).toEqual({ kind: 'cast', member: cast[1] });
    expect(resolveSpeaker('Avi', show('1000x', cast))).toEqual({ kind: 'cast', member: cast[0] });
  });

  it('takes a guest spelling from the description', () => {
    const description = '🔴LIVE ON TWITCH: twitch.tv/threadguy\n\nMy full interview with Kyle Soska!\n\nTIMESTAMPS:\n7:32 Soska’s invisible $BCH trade';
    const s = show('threadguy', [], "OpenAI is About to Crack Bitcoin (here's what happens next)", description);
    expect(resolveSpeaker('Kyle Saska', s)).toEqual({ kind: 'written', name: 'Kyle Soska' });
    expect(resolveSpeaker('Soska', s)).toEqual({ kind: 'written', name: 'Kyle Soska' });
  });

  it('keeps a guest name apart from the heading on the next line', () => {
    const description = '🔴LIVE ON TWITCH: twitch.tv/threadguy\n\nMy full interview with GoodAlexander...\n\nTIMESTAMPS:\n0:00 Intro';
    expect(resolveSpeaker('GoodAlexander', show('threadguy', [], 'What it means for the market', description))).toEqual({ kind: 'written', name: 'GoodAlexander' });
    expect(writtenNames(description)).not.toContain('GoodAlexander TIMESTAMPS');
  });

  it('does not join a name to the next sentence or to a label in capitals', () => {
    expect(writtenNames('We sat down with Kyle Soska. Today he explains the trade.')).not.toContain('Soska Today');
    expect(writtenNames('Dr. Kyle Soska joins')).toContain('Dr Kyle Soska');
    const s = show('threadguy', [], null, 'My guest is Kyle Soska LIVE from New York');
    expect(resolveSpeaker('Soska', s)).toEqual({ kind: 'written', name: 'Kyle Soska' });
  });

  it('takes a guest from an all-caps title', () => {
    expect(resolveSpeaker('Clavicular', show('rasmr', [], 'LIVE: DISCUSSING BITCOIN WITH CLAVICULAR'))).toEqual({ kind: 'written', name: 'Clavicular' });
  });

  it('marks a name found only in the captions', () => {
    expect(resolveSpeaker('Huff', show('1000x', [], 'Generating Alpha From Pair Trading', 'A conversation about pairs.'))).toEqual({ kind: 'heard', name: 'Huff' });
  });

  it('ignores voice labels and empty names', () => {
    expect(resolveSpeaker('Speaker 2', show('threadguy'))).toEqual({ kind: 'none' });
    expect(resolveSpeaker(null, show('threadguy'))).toEqual({ kind: 'none' });
    expect(resolveSpeaker('  ', show('threadguy'))).toEqual({ kind: 'none' });
  });
});

describe('castOf', () => {
  it('drops malformed members and fills defaults', () => {
    expect(castOf([{ name: ' Kix ', role: 'nope', aliases: ['Kicks', 3], handle: '@kix' }, { role: 'host' }, 'x'])).toEqual([
      { name: 'Kix', role: 'host', aliases: ['Kicks'], handle: 'kix' },
    ]);
    expect(castOf(null)).toEqual([]);
  });
});

describe('the show prompt', () => {
  it('carries the description and the cast', () => {
    const doc = renderDocument(
      {
        platform: 'youtube',
        kind: 'episode',
        source_name: '1000x',
        handle: null,
        title: 'Fed Raises Rates',
        text: '',
        published_at: '2026-12-09T00:00:00Z',
        cast: [{ name: 'Avi Felman', role: 'host', aliases: ['Avi'], handle: 'AviFelman' }],
        raw: { description: 'Avi is sidelined.\n\nFollow Avi: https://x.com/AviFelman' },
      },
      '[0:00:01] hello',
    );
    expect(doc).toContain('<description>\nAvi is sidelined.\n\nFollow Avi: x.com/AviFelman\n</description>');
    expect(doc).toContain('<cast>\n- Avi Felman: co-host; X @AviFelman; also written or heard as Avi\n</cast>');
  });

  it('leaves both out of posts and articles', () => {
    const doc = renderDocument({ platform: 'rss', kind: 'article', source_name: 'A', handle: null, title: 'T', text: '', published_at: '2026-12-09T00:00:00Z', raw: { description: 'x' } }, 'body');
    expect(doc).not.toContain('<description>');
  });

  it('cuts a long description at a word', () => {
    expect(cleanDescription('word '.repeat(1000), 20)).toBe('word word word word …');
  });
});
