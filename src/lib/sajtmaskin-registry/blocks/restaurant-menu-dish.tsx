import styles from "./restaurant-menu-tabs.module.css";

export interface MenuDish {
  id: string;
  name: string;
  description?: string;
  price: string;
}

export function RestaurantMenuDish({ dish }: { dish: MenuDish }) {
  return (
    <li className={styles.dish}>
      <p data-sajtmaskin-menu-dish-name className="text-lg font-medium">{dish.name}</p>
      {dish.description && <p className="mt-1 text-sm text-muted-foreground">{dish.description}</p>}
      <p className="mt-3 text-sm font-medium tabular-nums">{dish.price}</p>
    </li>
  );
}
