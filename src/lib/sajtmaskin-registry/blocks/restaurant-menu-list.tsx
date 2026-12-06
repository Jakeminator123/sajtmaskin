export interface RestaurantMenuGroup {
  id: string;
  title: string;
  dishes: ReadonlyArray<{
    id: string;
    name: string;
    description?: string;
    price: string;
  }>;
}

export function RestaurantMenuList({
  id,
  title,
  groups,
}: {
  id?: string;
  title: string;
  groups: readonly RestaurantMenuGroup[];
}) {
  return (
    <section id={id} aria-label={title} data-sajtmaskin-registry-menu="@sajtmaskin/restaurant-menu-list" className="mx-auto max-w-4xl px-5 py-12 sm:px-8 sm:py-16">
      <h2 className="text-3xl font-semibold sm:text-4xl">{title}</h2>
      <div className="mt-8 grid gap-x-12 gap-y-10 sm:grid-cols-2">
        {groups.map((group) => (
          <div key={group.id}>
            <h3 className="border-b border-border pb-3 text-xl font-medium">{group.title}</h3>
            <ul className="divide-y divide-border">
              {group.dishes.map((dish) => (
                <li key={dish.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-3">
                  <div className="min-w-0">
                    <p data-sajtmaskin-menu-dish-name className="break-words font-medium">{dish.name}</p>
                    {dish.description && (
                      <p className="mt-1 break-words text-sm text-muted-foreground">{dish.description}</p>
                    )}
                  </div>
                  <span className="text-right text-sm tabular-nums">{dish.price}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
