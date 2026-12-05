/**
 * Client-safe template exports.
 *
 * Keep this file limited to static catalog data/helpers that do not touch
 * filesystem-backed search or server-only providers.
 */
export {
  getAllV0Categories,
  getTemplatesByCategory,
  type Template,
} from "./template-data";
