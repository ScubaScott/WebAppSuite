<?php
// FoodScan configuration template.
// Copy this file to config.php (same folder), fill in the values, and upload config.php by hand.
// config.php is git-ignored so the real key never reaches the repository.

// Free USDA FoodData Central key: https://fdc.nal.usda.gov/api-key-signup
define('FOODSCAN_USDA_API_KEY', 'PASTE_YOUR_USDA_KEY_HERE');

// fatsecret Platform keys (restaurant search): https://platform.fatsecret.com/my-account/api-key
// The Client Secret is a password. Tokens are only issued to the IP addresses registered for the key
// (see README: "Restaurant search").
define('FOODSCAN_FATSECRET_CLIENT_ID', 'PASTE_FATSECRET_CLIENT_ID_HERE');
define('FOODSCAN_FATSECRET_CLIENT_SECRET', 'PASTE_FATSECRET_CLIENT_SECRET_HERE');
// OAuth scope requested for the token: 'basic' for the free Basic edition. Premier Free / Premier
// accounts can use 'premier' (adds optional response data such as food images and attributes).
define('FOODSCAN_FATSECRET_SCOPE', 'basic');

// Contact address sent in the Open Food Facts User-Agent header: "FoodScanPOC/0.1 (address)"
define('FOODSCAN_OFF_CONTACT', 'OWNER_EMAIL');
