# USDA FoodData Central (ch101, thử ước vi chất món)

Tải ngày 2026-12-14 từ https://fdc.nal.usda.gov/download-datasets/ (CC0 1.0, phạm vi công cộng; USDA đề nghị ghi
nguồn: U.S. Department of Agriculture, Agricultural Research Service, Beltsville Human Nutrition Research Center.
FoodData Central. https://fdc.nal.usda.gov/).

| Tệp zip (`zip/`) | SHA-256 |
|---|---|
| FoodData_Central_sr_legacy_food_csv_2018-04.zip | b80817294b8850530aaedf2e515c02593b1824f763a0ff356e5c2081643e6fd0 |
| FoodData_Central_foundation_food_csv_2026-04-30.zip | 70457ee9d9342f43bda2010318c85f04210c689fdeb9cd2da4c513b0e8dbc655 |
| FoodData_Central_survey_food_csv_2024-10-31.zip (FNDDS) | 5ccc25ec2777a8982fbb61378a42f415316173eb11e48c9a8ba4cb19f5a4f29c |

Giải nén vào `raw/<tên zip>/`. Bản Foundation mới nhất 2026-10-29 thiếu food.csv, food_nutrient.csv,
food_portion.csv nên dùng bản 2026-04-30. FNDDS ghi mã chất dinh dưỡng kiểu cũ (208 = kcal, 203 = đạm...).
Script dùng: `ML/src/evaluation/usda_estimate_trial.py`.
