import { composePartialFeaturedRow } from '../src/utils/featuredEventLayout';

type EventStub = { id: string; isFeatured: boolean };

const event = (id: string, isFeatured = false): EventStub => ({ id, isFeatured });

describe('partial featured event rows', () => {
  test('fills the remaining desktop columns with the next non-featured events', () => {
    const featured = [event('featured-1'), event('featured-2')];
    const regular = [
      ...featured,
      event('normal-1'),
      event('normal-2'),
      event('normal-3'),
    ];

    const result = composePartialFeaturedRow(featured, regular, 3, true);

    expect(result.isPartial).toBe(true);
    expect(result.fillerEvents.map(({ id }) => id)).toEqual(['normal-1']);
    expect(result.remainingEvents.map(({ id }) => id)).toEqual([
      'normal-2',
      'normal-3',
    ]);
  });

  test('fills one remaining tablet column and leaves no duplicates in the grid', () => {
    const featured = [event('featured-1')];
    const regular = [event('featured-1', true), event('normal-1'), event('normal-2')];

    const result = composePartialFeaturedRow(featured, regular, 2, true);

    expect(result.fillerEvents.map(({ id }) => id)).toEqual(['normal-1']);
    expect(result.remainingEvents.map(({ id }) => id)).toEqual(['normal-2']);
  });

  test('keeps the existing list and carousel behavior for full rows and mobile', () => {
    const featured = [event('featured-1'), event('featured-2'), event('featured-3')];
    const regular = [...featured, event('normal-1')];

    const fullDesktop = composePartialFeaturedRow(featured, regular, 3, true);
    const tablet = composePartialFeaturedRow(featured.slice(0, 1), regular, 2, false);

    expect(fullDesktop.isPartial).toBe(false);
    expect(fullDesktop.fillerEvents).toEqual([]);
    expect(fullDesktop.remainingEvents).toBe(regular);
    expect(tablet.isPartial).toBe(false);
    expect(tablet.remainingEvents).toBe(regular);
  });

  test('uses only available regular events when there are not enough to fill the row', () => {
    const result = composePartialFeaturedRow(
      [event('featured-1')],
      [event('featured-1', true), event('normal-1')],
      3,
      true,
    );

    expect(result.fillerEvents.map(({ id }) => id)).toEqual(['normal-1']);
    expect(result.remainingEvents).toEqual([]);
  });
});
