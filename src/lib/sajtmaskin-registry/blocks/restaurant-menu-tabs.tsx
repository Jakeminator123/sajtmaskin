"use client";

import { Tabs } from "radix-ui";
import { RestaurantMenuDish, type MenuDish } from "./restaurant-menu-dish";
import styles from "./restaurant-menu-tabs.module.css";

interface MenuCategory {
  id: string;
  title: string;
  dishes: readonly MenuDish[];
}

export function RestaurantMenuTabs({
  id,
  title,
  categories,
}: {
  id?: string;
  title: string;
  categories: readonly MenuCategory[];
}) {
  if (categories.length === 0) return null;

  return (
    <section id={id} aria-label={title} data-sajtmaskin-registry-menu="@sajtmaskin/restaurant-menu-tabs" className="mx-auto max-w-5xl px-5 py-12 sm:px-8 sm:py-16">
      <h2 className="text-3xl font-semibold sm:text-4xl">{title}</h2>
      <Tabs.Root defaultValue={categories[0].id} className="mt-6">
        <Tabs.List aria-label={title} className={styles.categories}>
          {categories.map((category) => (
            <Tabs.Trigger key={category.id} value={category.id} className={styles.trigger}>
              {category.title}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {categories.map((category) => (
          <Tabs.Content key={category.id} value={category.id} className={styles.panel}>
            <ul className={styles.dishes}>
              {category.dishes.map((dish) => <RestaurantMenuDish key={dish.id} dish={dish} />)}
            </ul>
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </section>
  );
}
