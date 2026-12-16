<?php
// FoodScan configuration template.
// Copy this file to config.php (same folder), fill in the values, and upload config.php by hand.
// config.php is git-ignored so the real key never reaches the repository.

// Free USDA FoodData Central key: https://fdc.nal.usda.gov/api-key-signup
define('FOODSCAN_USDA_API_KEY', 'PASTE_YOUR_USDA_KEY_HERE');

// Contact address sent in the Open Food Facts User-Agent header: "FoodScanPOC/0.1 (address)"
define('FOODSCAN_OFF_CONTACT', 'OWNER_EMAIL');
