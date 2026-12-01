"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface MenuCategory {
  id: string;
  title: string;
  dishes: ReadonlyArray<{ id: string; name: string; description?: string; price: string }>;
}

export function RestaurantMenuTabs({
  title,
  categories,
}: {
  title: string;
  categories: readonly MenuCategory[];
}) {
  if (categories.length === 0) return null;

  return (
    <section aria-label={title} className="mx-auto max-w-5xl px-5 py-12 sm:px-8 sm:py-16">
      <h2 className="text-3xl font-semibold sm:text-4xl">{title}</h2>
      <Tabs defaultValue={categories[0].id} className="mt-6">
        <TabsList aria-label={title} className="h-auto max-w-full flex-wrap justify-start gap-1">
          {categories.map((category) => (
            <TabsTrigger key={category.id} value={category.id} className="max-w-full break-words whitespace-normal">
              {category.title}
            </TabsTrigger>
          ))}
        </TabsList>
        {categories.map((category) => (
          <TabsContent key={category.id} value={category.id}>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {category.dishes.map((dish) => (
                <li key={dish.id} className="min-w-0 rounded-lg border border-border p-4">
                  <p className="break-words text-lg font-medium">{dish.name}</p>
                  {dish.description && (
                    <p className="mt-1 break-words text-sm text-muted-foreground">{dish.description}</p>
                  )}
                  <p className="mt-3 text-sm font-medium tabular-nums">{dish.price}</p>
                </li>
              ))}
            </ul>
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
