type FeaturedLayoutEvent = {
  id: string;
  isFeatured?: boolean;
};

export const composePartialFeaturedRow = <T extends FeaturedLayoutEvent>(
  featuredEvents: T[],
  regularEvents: T[],
  visibleCardCount: number,
  enabled: boolean,
) => {
  const isPartial = enabled
    && featuredEvents.length > 0
    && featuredEvents.length < visibleCardCount;

  if (!isPartial) {
    return {
      isPartial: false,
      fillerEvents: [] as T[],
      remainingEvents: regularEvents,
    };
  }

  const featuredIds = new Set(featuredEvents.map((event) => event.id));
  const fillerEvents = regularEvents
    .filter((event) => !event.isFeatured && !featuredIds.has(event.id))
    .slice(0, visibleCardCount - featuredEvents.length);
  const topRowIds = new Set([
    ...featuredEvents.map((event) => event.id),
    ...fillerEvents.map((event) => event.id),
  ]);

  return {
    isPartial: true,
    fillerEvents,
    remainingEvents: regularEvents.filter((event) => !topRowIds.has(event.id)),
  };
};
