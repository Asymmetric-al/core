import * as migration_20260515_173042_init_payload_cms from "./20260515_173042_init_payload_cms";
import * as migration_20261022_002409_payload_v4_sizes_to_variants from "./20261022_002409_payload_v4_sizes_to_variants";
import * as migration_20261022_002412_payload_v4_public_beta_metadata from "./20261022_002412_payload_v4_public_beta_metadata";
import * as migration_20261117_040437_payload_v4_beta_9_upload_state from "./20261117_040437_payload_v4_beta_9_upload_state";
import * as migration_20261117_082928_cms_runtime_ledger_read_only from "./20261117_082928_cms_runtime_ledger_read_only";
import * as migration_20261125_120829_clean_baseline from "./20261125_120829_clean_baseline";
import * as migration_20261228_151623_save_receipts from "./20261228_151623_save_receipts";
import * as migration_20261228_212910_al1353_articles from "./20261228_212910_al1353_articles";
import * as migration_20261229_025838_page_forms from "./20261229_025838_page_forms";
import * as migration_20261229_030000_page_tree from "./20261229_030000_page_tree";
import * as migration_20261229_030500_two_menus from "./20261229_030500_two_menus";
import * as migration_20261229_031000_page_orders from "./20261229_031000_page_orders";
import * as migration_20261229_031500_al1376_content_library_folders from "./20261229_031500_al1376_content_library_folders";
import * as migration_20261229_034108_page_history from "./20261229_034108_page_history";
import * as migration_20261231_100000_save_receipts_limit from "./20261231_100000_save_receipts_limit";
import * as migration_20270101_000100_folder_generation from "./20270101_000100_folder_generation";
import * as migration_20270101_000200_publish_capacity from "./20270101_000200_publish_capacity";
import * as migration_20270101_093732_menu_history from "./20270101_093732_menu_history";
import * as migration_20270102_000100_operation_capacity from "./20270102_000100_operation_capacity";

export const migrations = [
  {
    up: migration_20260515_173042_init_payload_cms.up,
    down: migration_20260515_173042_init_payload_cms.down,
    name: "20260515_173042_init_payload_cms",
  },
  {
    up: migration_20261022_002409_payload_v4_sizes_to_variants.up,
    down: migration_20261022_002409_payload_v4_sizes_to_variants.down,
    name: "20261022_002409_payload_v4_sizes_to_variants",
  },
  {
    up: migration_20261022_002412_payload_v4_public_beta_metadata.up,
    down: migration_20261022_002412_payload_v4_public_beta_metadata.down,
    name: "20261022_002412_payload_v4_public_beta_metadata",
  },
  {
    up: migration_20261117_040437_payload_v4_beta_9_upload_state.up,
    down: migration_20261117_040437_payload_v4_beta_9_upload_state.down,
    name: "20261117_040437_payload_v4_beta_9_upload_state",
  },
  {
    up: migration_20261117_082928_cms_runtime_ledger_read_only.up,
    down: migration_20261117_082928_cms_runtime_ledger_read_only.down,
    name: "20261117_082928_cms_runtime_ledger_read_only",
  },
  {
    up: migration_20261125_120829_clean_baseline.up,
    down: migration_20261125_120829_clean_baseline.down,
    name: "20261125_120829_clean_baseline",
  },
  {
    up: migration_20261228_151623_save_receipts.up,
    down: migration_20261228_151623_save_receipts.down,
    name: "20261228_151623_save_receipts",
  },
  {
    up: migration_20261228_212910_al1353_articles.up,
    down: migration_20261228_212910_al1353_articles.down,
    name: "20261228_212910_al1353_articles",
  },
  {
    up: migration_20261229_025838_page_forms.up,
    down: migration_20261229_025838_page_forms.down,
    name: "20261229_025838_page_forms",
  },
  {
    up: migration_20261229_030000_page_tree.up,
    down: migration_20261229_030000_page_tree.down,
    name: "20261229_030000_page_tree",
  },
  {
    up: migration_20261229_030500_two_menus.up,
    down: migration_20261229_030500_two_menus.down,
    name: "20261229_030500_two_menus",
  },
  {
    up: migration_20261229_031000_page_orders.up,
    down: migration_20261229_031000_page_orders.down,
    name: "20261229_031000_page_orders",
  },
  {
    up: migration_20261229_031500_al1376_content_library_folders.up,
    down: migration_20261229_031500_al1376_content_library_folders.down,
    name: "20261229_031500_al1376_content_library_folders",
  },
  {
    up: migration_20261229_034108_page_history.up,
    down: migration_20261229_034108_page_history.down,
    name: "20261229_034108_page_history",
  },
  {
    up: migration_20261231_100000_save_receipts_limit.up,
    down: migration_20261231_100000_save_receipts_limit.down,
    name: "20261231_100000_save_receipts_limit",
  },
  {
    up: migration_20270101_000100_folder_generation.up,
    down: migration_20270101_000100_folder_generation.down,
    name: "20270101_000100_folder_generation",
  },
  {
    up: migration_20270101_000200_publish_capacity.up,
    down: migration_20270101_000200_publish_capacity.down,
    name: "20270101_000200_publish_capacity",
  },
  {
    up: migration_20270101_093732_menu_history.up,
    down: migration_20270101_093732_menu_history.down,
    name: "20270101_093732_menu_history",
  },
  {
    up: migration_20270102_000100_operation_capacity.up,
    down: migration_20270102_000100_operation_capacity.down,
    name: "20270102_000100_operation_capacity",
  },
];
