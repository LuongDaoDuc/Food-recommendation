import { ACTIVITY_LEVELS, GENDERS, GOALS, HealthInput, HealthMetrics } from './api/endpoints';
import { GOAL_ADJUSTMENT_KCAL } from './forms';
import { num, t } from './i18n';

/**
 * How the numbers on the health pages are calculated (ch.97): the text behind
 * every ⓘ button and the /methods page. The rules themselves live in the
 * Backend (nutrition.calculator.ts, meal-planner.ts); this file only explains
 * them, so a change there must be written here too. Sources: the same entries
 * as Report/nguon_tham_khao_calo_dinh_duong.txt (the bracketed numbers).
 *
 * Every text is English and goes through t(); the Vietnamese is in
 * locales/vi.ts (methods.test.ts checks that each one has an entry).
 */

export type SourceId =
  | 'who2004' | 'deurenberg1991' | 'mifflin1990' | 'frankenfield2005' | 'fao2004' | 'aha2013' | 'hall2011'
  | 'iom2005' | 'who_diet' | 'efsa2012' | 'leidy2015' | 'phillips2016' | 'wycherley2012' | 'morton2018'
  | 'bray2012' | 'dobbie2026' | 'dri_vitamins' | 'dri_elements' | 'thomas2016' | 'usda_fdc' | 'usda_retention'
  | 'medlineplus_warfarin'
  | 'medlineplus_potassium'
  | 'medlineplus_high_potassium'
  | 'medlineplus_vitamins'
  | 'medlineplus_iron_deficiency'
  | 'cusack2013'
  | 'wang2014'
  | 'jones2025' | 'eckel2013' | 'byt5481' | 'ada2027' | 'snook2021' | 'leboff2022' | 'niddk_lactose' | 'kdigo2024' | 'byt2388' | 'niddk_ckd' | 'nkf_potassium'
  | 'fitzgerald2020' | 'easl2024' | 'niddk_gerd' | 'niddk_stones' | 'siener2021'
  | 'nhlbi_iron' | 'niams_gout' | 'niddk_gastritis';

export interface Source {
  /** Citation as published (not translated). */
  cite: string;
  url: string;
}

/** Titles, journals and pages of the PubMed entries were checked on Europe PMC (2026-12-14). */
export const SOURCES: Record<SourceId, Source> = {
  who2004: {
    cite: 'WHO Expert Consultation. Appropriate body-mass index for Asian populations and its implications for policy and intervention strategies. Lancet 2004;363:157–163.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/14726171/',
  },
  deurenberg1991: {
    cite: 'Deurenberg P, Weststrate JA, Seidell JC. Body mass index as a measure of body fatness: age- and sex-specific prediction formulas. Br J Nutr 1991;65:105–114.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/2043597/',
  },
  mifflin1990: {
    cite: 'Mifflin MD, St Jeor ST, Hill LA, et al. A new predictive equation for resting energy expenditure in healthy individuals. Am J Clin Nutr 1990;51:241–247.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/2305711/',
  },
  frankenfield2005: {
    cite: 'Frankenfield D, Roth-Yousey L, Compher C. Comparison of predictive equations for resting metabolic rate in healthy nonobese and obese adults: a systematic review. J Am Diet Assoc 2005;105:775–789.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/15883556/',
  },
  fao2004: {
    cite: 'FAO/WHO/UNU. Human energy requirements: report of a Joint FAO/WHO/UNU Expert Consultation. FAO Food and Nutrition Technical Report Series 1. Rome: FAO, 2004.',
    url: 'https://www.fao.org/4/y5686e/y5686e.pdf',
  },
  aha2013: {
    cite: 'Jensen MD, Ryan DH, Apovian CM, et al. 2013 AHA/ACC/TOS guideline for the management of overweight and obesity in adults. Circulation 2014;129:S102–S138.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/24222017/',
  },
  hall2011: {
    cite: 'Hall KD, Sacks G, Chandramohan D, et al. Quantification of the effect of energy imbalance on bodyweight. Lancet 2011;378:826–837.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/21872751/',
  },
  iom2005: {
    cite: 'Institute of Medicine. Dietary Reference Intakes for Energy, Carbohydrate, Fiber, Fat, Fatty Acids, Cholesterol, Protein, and Amino Acids. Washington, DC: National Academies Press, 2005.',
    url: 'https://nap.edu/read/10490/chapter/13',
  },
  who_diet: {
    cite: 'World Health Organization. Healthy diet (fact sheet).',
    url: 'https://www.who.int/news-room/fact-sheets/detail/healthy-diet',
  },
  efsa2012: {
    cite: 'EFSA Panel on Dietetic Products, Nutrition and Allergies. Scientific Opinion on Dietary Reference Values for protein. EFSA Journal 2012;10(2):2557.',
    url: 'https://doi.org/10.2903/j.efsa.2012.2557',
  },
  leidy2015: {
    cite: 'Leidy HJ, Clifton PM, Astrup A, et al. The role of protein in weight loss and maintenance. Am J Clin Nutr 2015;101:1320S–1329S.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/25926512/',
  },
  phillips2016: {
    cite: 'Phillips SM, Chevalier S, Leidy HJ. Protein "requirements" beyond the RDA: implications for optimizing health. Appl Physiol Nutr Metab 2016;41:565–572.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/26960445/',
  },
  wycherley2012: {
    cite: 'Wycherley TP, Moran LJ, Clifton PM, et al. Effects of energy-restricted high-protein, low-fat compared with standard-protein, low-fat diets: a meta-analysis of randomized controlled trials. Am J Clin Nutr 2012;96:1281–1298.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/23097268/',
  },
  morton2018: {
    cite: 'Morton RW, Murphy KT, McKellar SR, et al. A systematic review, meta-analysis and meta-regression of the effect of protein supplementation on resistance training-induced gains in muscle mass and strength. Br J Sports Med 2018;52:376–384.',
    url: 'https://doi.org/10.1136/bjsports-2017-097608',
  },
  bray2012: {
    cite: 'Bray GA, Smith SR, de Jonge L, et al. Effect of dietary protein content on weight gain, energy expenditure, and body composition during overeating: a randomized controlled trial. JAMA 2012;307:47–55.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/22215165/',
  },
  dobbie2026: {
    cite: 'Dobbie LJ, Tolvanen L, Alves D, et al. Nutritional, functional, and psychological considerations for incretin-based therapies in adults: an EASO, EFAD, and ECPO Consensus Statement. Lancet Diabetes Endocrinol 2026;14:754–777.',
    url: 'https://doi.org/10.1016/S2213-8587(26)00122-1',
  },
  // Ch.100: the US/Canada DRI tables, read on the Health Canada copy (page details 2025-11-19).
  dri_vitamins: {
    cite: 'Health Canada. Dietary Reference Intakes tables: reference values for vitamins (US/Canada Dietary Reference Intakes, Institute of Medicine; vitamin D 2011).',
    url: 'https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/reference-values-vitamins-dietary-reference-intakes-tables-2005.html',
  },
  dri_elements: {
    cite: 'Health Canada. Dietary Reference Intakes tables: reference values for elements (US/Canada Dietary Reference Intakes, Institute of Medicine; calcium 2011, sodium and potassium 2019).',
    url: 'https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/reference-values-elements.html',
  },
  thomas2016: {
    cite: 'Thomas DT, Erdman KA, Burke LM. Position of the Academy of Nutrition and Dietetics, Dietitians of Canada, and the American College of Sports Medicine: nutrition and athletic performance. J Acad Nutr Diet 2016;116:501–528.',
    url: 'https://doi.org/10.1016/j.jand.2015.12.006',
  },
  // Ch.101: public domain (CC0) USDA data used to estimate recipe vitamins and minerals.
  usda_fdc: {
    cite: 'U.S. Department of Agriculture, Agricultural Research Service. FoodData Central: SR Legacy (2018) and Food and Nutrient Database for Dietary Studies (2024).',
    url: 'https://fdc.nal.usda.gov/',
  },
  medlineplus_warfarin: {
    cite: 'MedlinePlus, U.S. National Library of Medicine. Warfarin (revised March 15, 2026).',
    url: 'https://medlineplus.gov/druginfo/meds/a682277.html',
  },
  // Ch.118: advice on potassium for people with kidney problems or on some medicines.
  medlineplus_potassium: {
    cite: 'MedlinePlus Medical Encyclopedia, U.S. National Library of Medicine. Potassium in diet (reviewed April 30, 2026).',
    url: 'https://medlineplus.gov/ency/article/002413.htm',
  },
  medlineplus_high_potassium: {
    cite: 'MedlinePlus Medical Encyclopedia, U.S. National Library of Medicine. High potassium level (reviewed October 1, 2025).',
    url: 'https://medlineplus.gov/ency/article/001179.htm',
  },
  // Ch.120: the needs are for healthy people; a deficiency is a matter for a doctor.
  medlineplus_vitamins: {
    cite: 'MedlinePlus Medical Encyclopedia, U.S. National Library of Medicine. Vitamins (reviewed January 21, 2025).',
    url: 'https://medlineplus.gov/ency/article/002399.htm',
  },
  medlineplus_iron_deficiency: {
    cite: 'MedlinePlus Medical Encyclopedia, U.S. National Library of Medicine. Iron deficiency anemia (reviewed April 1, 2025).',
    url: 'https://medlineplus.gov/ency/article/000584.htm',
  },
  // Ch.122: the optional blood type list.
  cusack2013: {
    cite: 'Cusack L, De Buck E, Compernolle V, Vandekerckhove P. Blood type diets lack supporting evidence: a systematic review. Am J Clin Nutr 2013;98:99–104.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/23697707/',
  },
  wang2014: {
    cite: 'Wang J, García-Bailo B, Nielsen DE, El-Sohemy A. ABO genotype, ‘blood-type’ diet and cardiometabolic risk factors. PLoS ONE 2014;9(1):e84749.',
    url: 'https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0084749',
  },
  // Ch.122: health conditions.
  jones2025: {
    cite: 'Jones DW, Ferdinand KC, Taler SJ, et al. 2025 AHA/ACC guideline for the prevention, detection, evaluation, and management of high blood pressure in adults. J Am Coll Cardiol 2025;86:1567–1678.',
    url: 'https://doi.org/10.1016/j.jacc.2025.05.007',
  },
  eckel2013: {
    cite: 'Eckel RH, Jakicic JM, Ard JD, et al. 2013 AHA/ACC guideline on lifestyle management to reduce cardiovascular risk. Circulation 2014;129:S76–S99.',
    url: 'https://doi.org/10.1161/01.cir.0000437740.48606.d1',
  },
  byt5481: {
    cite: 'Ministry of Health of Viet Nam. Decision 5481/QĐ-BYT (30 December 2020): guideline for the diagnosis and treatment of type 2 diabetes.',
    url: 'https://caselaw.vn/van-ban-phap-luat/369321-quyet-dinh-so-5481-qd-byt-ngay-30-12-2020-ve-tai-lieu-chuyen-mon-huong-dan-chan-doan-va-dieu-tri-dai-thao-duong-tip-2-ban-hanh-boi-bo-truong-bo-y-te',
  },
  ada2027: {
    cite: 'American Diabetes Association. Facilitating positive health behaviors and well-being to improve health outcomes: Standards of Care in Diabetes—2027. Diabetes Care 2027;50(Suppl 1):S95–S143.',
    url: 'https://doi.org/10.2337/dc27-S005',
  },
  snook2021: {
    cite: 'Snook J, Bhala N, Beales ILP, et al. British Society of Gastroenterology guidelines for the management of iron deficiency anaemia in adults. Gut 2021;70:2030–2051.',
    url: 'https://doi.org/10.1136/gutjnl-2021-325210',
  },
  leboff2022: {
    cite: 'LeBoff MS, Greenspan SL, Insogna KL, et al. The clinician’s guide to prevention and treatment of osteoporosis. Osteoporos Int 2022;33:2049–2102.',
    url: 'https://doi.org/10.1007/s00198-021-05900-y',
  },
  niddk_lactose: {
    cite: 'National Institute of Diabetes and Digestive and Kidney Diseases. Eating, diet, and nutrition for lactose intolerance (reviewed February 2018).',
    url: 'https://www.niddk.nih.gov/health-information/digestive-diseases/lactose-intolerance/eating-diet-nutrition',
  },
  byt2388: {
    cite: 'Ministry of Health of Viet Nam. Decision 2388/QĐ-BYT (12 August 2024): guideline for the diagnosis and treatment of chronic kidney disease and some kidney disorders.',
    url: 'https://vnras.com/huong-dan-chan-doan-va-dieu-tri-benh-than-man-va-mot-so-benh-ly-than-theo-bo-y-te-quyet-dinh-so-2388-qd-byt-ngay-12-08-2024/',
  },
  kdigo2024: {
    cite: 'Kidney Disease: Improving Global Outcomes (KDIGO) CKD Work Group. KDIGO 2024 clinical practice guideline for the evaluation and management of chronic kidney disease. Kidney Int 2024;105(4S):S117–S314.',
    url: 'https://doi.org/10.1016/j.kint.2023.10.018',
  },
  niddk_ckd: {
    cite: 'National Institute of Diabetes and Digestive and Kidney Diseases. Healthy eating for adults with chronic kidney disease (reviewed January 2025).',
    url: 'https://www.niddk.nih.gov/health-information/kidney-disease/chronic-kidney-disease-ckd/healthy-eating-adults-chronic-kidney-disease',
  },
  nkf_potassium: {
    cite: 'National Kidney Foundation. Potassium and your CKD diet (fact sheet, 2011).',
    url: 'https://www.kidney.org/kidney-topics/potassium-your-ckd-diet',
  },
  fitzgerald2020: {
    cite: 'FitzGerald JD, Dalbeth N, Mikuls T, et al. 2020 American College of Rheumatology guideline for the management of gout. Arthritis Care Res 2020;72:744–760.',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10563586/',
  },
  easl2024: {
    cite: 'European Association for the Study of the Liver, European Association for the Study of Diabetes, European Association for the Study of Obesity. Clinical practice guidelines on the management of metabolic dysfunction-associated steatotic liver disease (MASLD): executive summary. Diabetologia 2024;67:2375–2392.',
    url: 'https://doi.org/10.1007/s00125-024-06196-3',
  },
  niddk_gerd: {
    cite: 'National Institute of Diabetes and Digestive and Kidney Diseases. Eating, diet, and nutrition for GER and GERD (reviewed July 2020).',
    url: 'https://www.niddk.nih.gov/health-information/digestive-diseases/acid-reflux-ger-gerd-adults/eating-diet-nutrition',
  },
  siener2021: {
    cite: 'Siener R. Nutrition and kidney stone disease. Nutrients 2021;13(6):1917. Supported in part by the Association of German Mineral Water Bottlers.',
    url: 'https://doi.org/10.3390/nu13061917',
  },
  niddk_stones: {
    cite: 'National Institute of Diabetes and Digestive and Kidney Diseases. Eating, diet, and nutrition for kidney stones (reviewed May 2017).',
    url: 'https://www.niddk.nih.gov/health-information/urologic-diseases/kidney-stones/eating-diet-nutrition',
  },
  // Ch.123: foods to eat more of and to limit.
  nhlbi_iron: {
    cite: 'National Heart, Lung, and Blood Institute. Iron-deficiency anemia (updated March 2022).',
    url: 'https://www.nhlbi.nih.gov/health/anemia/iron-deficiency-anemia',
  },
  niams_gout: {
    cite: 'National Institute of Arthritis and Musculoskeletal and Skin Diseases. Gout: diagnosis, treatment, and steps to take.',
    url: 'https://www.niams.nih.gov/health-topics/gout/diagnosis-treatment-and-steps-to-take',
  },
  niddk_gastritis: {
    cite: 'National Institute of Diabetes and Digestive and Kidney Diseases. Eating, diet, and nutrition for gastritis and gastropathy (reviewed August 2019).',
    url: 'https://www.niddk.nih.gov/health-information/digestive-diseases/gastritis-gastropathy/eating-diet-nutrition',
  },
  usda_retention: {
    cite: 'U.S. Department of Agriculture, Agricultural Research Service, Nutrient Data Laboratory. USDA Table of Nutrient Retention Factors, Release 6 (2007).',
    url: 'https://doi.org/10.15482/USDA.ADC/1409034',
  },
};

/** Must match ACTIVITY_MULTIPLIERS in Backend nutrition.calculator.ts (ch.86). */
export const ACTIVITY_FACTORS: Record<(typeof ACTIVITY_LEVELS)[number], number> = {
  sedentary: 1.4, light: 1.4, moderate: 1.55, active: 1.725, very_active: 1.9,
};
/** Must match MINIMUM_DAILY_CALORIES in the Backend. */
export const MINIMUM_CALORIES: Record<(typeof GENDERS)[number], number> = { male: 1500, female: 1200 };
/** Ch.98 (fibre a plan target since ch.99). Must match FIBER_MIN_G_PER_1000_KCAL and FREE_SUGARS_MAX_ENERGY_SHARE in the Backend. */
export const FIBER_G_PER_1000_KCAL = 14;
export const SUGAR_MAX_ENERGY_SHARE = 0.1;

export type TopicId =
  | 'bmi' | 'body-fat' | 'bmr' | 'tdee' | 'target' | 'protein' | 'fat' | 'carbohydrate'
  | 'saturated-fat' | 'sodium' | 'fiber' | 'sugar' | 'micronutrients' | 'recipe-micronutrients' | 'side-foods' | 'plan-check'
  | 'conditions' | 'blood-type' | 'daily-value';

export interface Topic {
  id: TopicId;
  title: string;
  /** The formula, or the rule in one line. */
  formula: string;
  /** Values filled into the formula and text ({name} placeholders). */
  vars?: () => Record<string, string>;
  text: string[];
  /** What the numbers cannot tell, and which parts are our own choices. */
  limits: string[];
  sources: SourceId[];
}

const factors = () => Object.fromEntries(
  Object.entries(ACTIVITY_FACTORS).map(([level, value]) => [level, num(value, 3)]),
);

export const TOPICS: Topic[] = [
  {
    id: 'bmi',
    title: 'Body mass index (BMI)',
    formula: 'BMI = weight (kg) ÷ height (m)²',
    text: [
      'Groups (WHO international cut-offs): underweight below 18.5, normal 18.5–24.9, overweight 25–29.9, obese 30 or more. Your BMI group decides which goals you can choose.',
    ],
    limits: [
      'BMI does not tell fat from muscle. WHO also discusses lower cut-offs for Asian populations; this system uses the international ones.',
    ],
    sources: ['who2004'],
  },
  {
    id: 'body-fat',
    title: 'Body fat (estimated)',
    formula: 'Body fat % = 1.20 × BMI + 0.23 × age − 16.2 (men) or − 5.4 (women)',
    text: [
      'An estimate from BMI and age (Deurenberg et al. 1991), not a measurement. It is shown for information only and does not change your targets. Values outside 3–70% are not shown.',
    ],
    limits: [
      'The group names (essential fat, athletes, fitness, average, obese) follow a widely used fitness chart whose original source we have not checked; they are not a diagnosis.',
      'The formula was derived from volunteers in the Netherlands with a BMI of 13.9–40.9. Its typical error is about 4 percentage points of body fat, and with obesity it slightly overestimates body fat.',
    ],
    sources: ['deurenberg1991'],
  },
  {
    id: 'bmr',
    title: 'Basal metabolic rate (BMR)',
    formula: 'BMR = 10 × weight (kg) + 6.25 × height (cm) − 5 × age + 5 (men) or − 161 (women)',
    text: [
      'The energy your body uses at rest, from the Mifflin–St Jeor equation. A systematic review found it the most reliable of four common equations for healthy adults with or without obesity.',
    ],
    limits: [
      'It is still an estimate: for some people it is more than 10% away from the measured value, and the studies behind it included few people from some ethnic groups.',
    ],
    sources: ['mifflin1990', 'frankenfield2005'],
  },
  {
    id: 'tdee',
    title: 'Total daily energy expenditure (TDEE)',
    formula: 'TDEE = BMR × activity factor',
    vars: factors,
    text: [
      'Activity factors: sedentary {sedentary}, light {light}, moderate {moderate}, active {active}, very active {very_active}.',
      'FAO/WHO/UNU describe daily energy needs as BMR × physical activity level and place sedentary or light lifestyles at 1.40–1.69. Its lower end, 1.40, is used for the two lowest levels.',
    ],
    limits: [
      'We found no published origin for 1.55, 1.725 and 1.9; they are widely used values and fall inside the FAO/WHO/UNU ranges. On that scale, our “moderate” level (1.55) still belongs to the sedentary or light group, and “active” and “very active” to the active or moderately active group (1.70–1.99). Those ranges describe groups of people, so your own needs may differ.',
    ],
    sources: ['fao2004'],
  },
  {
    id: 'target',
    title: 'Daily calorie target',
    formula: 'Target = TDEE + goal adjustment, never below 1,200 kcal (women) or 1,500 kcal (men)',
    text: [
      'Goal adjustments per day: lose weight −500 kcal, lose weight (mild) −250 kcal, maintain 0, gain weight (mild) +250 kcal, gain weight +500 kcal. Losing 500 kcal a day is offered only with overweight or obesity, the mild loss from a normal BMI up, and gaining weight only with underweight or a normal BMI.',
      'The 2013 AHA/ACC/TOS guideline for adults with overweight or obesity uses a deficit of 500 or 750 kcal a day, or 1,200–1,500 kcal a day for women and 1,500–1,800 for men; the minimums here are the lower ends of those ranges. A weight-loss goal is not offered when the minimum would leave no deficit.',
      'A warning appears when keeping the goal for a long time is projected to move BMI out of the normal range. The projection uses a rough relation from Hall et al. (2011): a lasting change of about 24 kcal a day changes body weight by about 1 kg in the end, about half of it within the first year.',
    ],
    limits: [
      'The −250 and +250 kcal steps are our own choices. For gaining weight we found no clinical guideline; +300 to +500 kcal a day is common advice.',
      'Hall et al. give the 24 kcal relation as a rule of thumb for an average adult with overweight: people with more body fat change more for the same calories, and individuals differ.',
    ],
    sources: ['aha2013', 'hall2011'],
  },
  {
    id: 'protein',
    title: 'Protein',
    formula: 'A range in g per kg of body weight that depends on the goal, kept within 10–35% of energy (1 g of protein = 4 kcal)',
    text: [
      'Weight loss: 1.2–1.6 g/kg and at least 25% of energy, which helps keep lean mass while eating less. Maintain: 0.83–1.6 g/kg (0.83 g/kg is the EFSA reference intake; 1.2–1.6 g/kg has been proposed as more optimal). Weight gain: 1.2–1.6 g/kg and at least 15% of energy; in resistance-training studies with protein supplements, intakes above about 1.6 g/kg added no more fat-free mass (an uncertain estimate: 1.0–2.2 g/kg).',
      'BMI 30 or more with a weight-loss goal: 1.0–1.5 g per kg of adjusted body weight (the weight at BMI 25 plus a third of the weight above it), at least 60 g and 10% of energy; a plan should stay below 2 g per kg of adjusted body weight.',
    ],
    limits: [
      'The rule for BMI 30 or more comes from a consensus statement written for adults taking incretin-based medicines (such as GLP-1 drugs); using it for everyone with obesity is our extension, and its protein ranges are expert opinion. A plan counts as too high in protein only above 35% of energy (or the 2 g/kg limit above), not above the recommended range. The 35% is not a limit of harm: the Institute of Medicine found too little data to set an upper limit for protein and chose 35% to fit with the fat and carbohydrate ranges.',
      'The 15% minimum for weight gain follows an 8-week overeating trial in 25 healthy adults aged 18–35 who ate about 950 kcal a day more than they needed: with 5% of energy from protein their lean mass did not increase, with 15% or 25% it did, and fat gain was similar in all groups. That surplus is larger than the +500 kcal used here.',
      'The 1.2–1.6 g/kg proposal is for high-quality protein, with about 30 g at each meal; the plans here count all protein together and do not check its quality or how it is spread over the day.',
    ],
    sources: ['leidy2015', 'wycherley2012', 'efsa2012', 'phillips2016', 'bray2012', 'morton2018', 'dobbie2026', 'iom2005'],
  },
  {
    id: 'fat',
    title: 'Fat',
    formula: 'Fat = 20–30% of energy ÷ 9 kcal per g',
    text: ['The overlap of the Institute of Medicine range (20–35% of energy) and the WHO advice (at most 30%).'],
    limits: [],
    sources: ['iom2005', 'who_diet'],
  },
  {
    id: 'carbohydrate',
    title: 'Carbohydrate',
    formula: 'Carbohydrate = energy left after protein and fat ÷ 4 kcal per g, kept within 45–65% of energy',
    text: ['With the 25% protein minimum of weight-loss goals and at least 20% fat, at most 55% of energy is left for carbohydrate.'],
    limits: [],
    sources: ['iom2005'],
  },
  {
    id: 'saturated-fat',
    title: 'Saturated fat',
    formula: 'Saturated fat < 10% of energy ÷ 9 kcal per g',
    text: ['WHO advice for adults.'],
    limits: [],
    sources: ['who_diet'],
  },
  {
    id: 'sodium',
    title: 'Sodium',
    formula: 'Sodium < 2,000 mg a day',
    text: ['WHO advice for adults: less than 2 g of sodium, about 5 g of salt, a day.'],
    limits: [],
    sources: ['who_diet'],
  },
  {
    id: 'fiber',
    title: 'Fibre',
    formula: 'Fibre at least 14 g per 1,000 kcal of the daily calorie target',
    text: [
      'The Institute of Medicine based its Adequate Intake for fibre (38 g a day for men and 25 g for women aged 19–50) on 14 g per 1,000 kcal, the intake that gave the most protection against coronary heart disease. Here the 14 g per 1,000 kcal is applied to your calorie target.',
      'Fibre is a meal plan target: the planner weighs a shortfall like one in the other nutrients, and a day with less fibre is shown as off target.',
    ],
    limits: [
      'Fibre amounts are the values Food.com publishes for each recipe. When a dish has no value, the day shows no fibre total and is not checked on fibre; the planner uses such a dish only when nothing else fits.',
      'Plans made before fibre became a target are checked on fibre only when every dish has a fibre value.',
    ],
    sources: ['iom2005'],
  },
  {
    id: 'sugar',
    title: 'Sugar',
    formula: 'Sugar below 10% of the daily calorie target ÷ 4 kcal per g',
    text: [
      'WHO advises keeping free sugars below 10% of energy, and below 5% for more benefit. Free sugars are the sugars added to food and drinks, and the sugars of honey, syrups and fruit juice.',
      'Advice only: a day above the limit is noted, but sugar is not a plan target and does not change which dishes are chosen.',
    ],
    limits: [
      'The recipe data gives total sugar, which also counts the natural sugar of fruit, vegetables and milk. Comparing it with the WHO limit for free sugars is therefore stricter than the advice: a day can be noted although its free sugars are below 10%.',
    ],
    sources: ['who_diet'],
  },
  {
    id: 'micronutrients',
    title: 'Vitamins and minerals',
    formula: 'Daily needs from the US/Canada Dietary Reference Intakes, by sex and age group (14–18, 19–30, 31–50 years)',
    text: [
      'For each nutrient the tables give a Recommended Dietary Allowance (RDA), enough for nearly all healthy people of that sex and age, or an Adequate Intake (AI) where too little is known to set one (here potassium and sodium). The upper limit is the most that is unlikely to cause harm.',
      'The needs do not change with body size, BMI or activity level; notes are shown instead. Smokers need 35 mg more vitamin C a day. A vegetarian diet needs 1.8 times as much iron and up to 50% more zinc. After 50, vitamin B12 should come mainly from fortified foods or a supplement.',
      'In a meal plan they are a secondary preference. After a day meets its other targets as well as it can, a dish may be swapped for one with an estimate when that lowers the day’s shortfall: the average over the 12 estimated nutrients of how much of the need is missing (0 when the need is met). A swap is only made when the day stays as close to its other targets and misses none of the targets it met, the dish ranks almost as well and a dish of a favourite cuisine stays in one. To give these swaps more choice, each meal also gets up to 100 extra dishes with an estimate, the ones richest in this person’s needs among those that suit the meal; they are used only for these swaps, so the plan before them is the same.',
      'A second plan is then made only from dishes with an estimate, leaving out the dishes already chosen. One of its days replaces the usual day when it has more dishes with an estimate, at least as many dishes of a favourite cuisine and no dish found on another day, and when the day with its side foods still meets every target and stays within ±5% of its calories. Otherwise the usual day stays.',
      'Each day shows how many of its dishes have an estimate and the sum of their values, next to the need (and the upper limit, where it covers all food). Dishes without an estimate add nothing, so the sum is a lower bound for the day: a need is shown as reached only when this known part reaches it, and an amount below the need is not marked as a fault.',
      'For women who train hard, iron needs may be up to 70% above the average requirement. Eating less to lose weight makes all needs harder to meet: about 6 mg of iron comes with every 1,000 kcal. A high body fat content is one of the risk factors for low vitamin D status.',
      'Some upper limits count only part of the intake: for vitamin A only preformed vitamin A (retinol), for vitamin E and folate only synthetic forms from supplements or fortified foods, and for magnesium only supplements or medicines, which is why the magnesium need from food can be above it. For sodium the WHO limit of 2,000 mg is shown; the Dietary Reference Intakes advise cutting down above 2,300 mg.',
      'The tables set no upper limit for potassium or vitamin B12, so the app shows none and plans do not cap them. People with kidney problems, particularly those on dialysis, are advised not to eat too many potassium-rich foods, and some heart and blood pressure medicines (ACE inhibitors, ARBs, potassium-sparing diuretics such as spironolactone) can raise blood potassium (MedlinePlus). The plan page and the needs table remind them to ask their doctor how much potassium to eat.',
      'The Dietary Reference Intakes are used to plan the intakes of healthy people (MedlinePlus). They are not a treatment for a deficiency. A deficiency is found by a doctor with blood tests: for iron, for example, the treatment may include iron supplements as well as iron-rich foods, and the iron level is usually measured before supplements are started. MedlinePlus also advises not to take more than 100% of the RDA in supplements unless a provider supervises it. The plan page and the needs table therefore remind people who have been told they lack a vitamin or mineral, or think they might, to ask their doctor.',
    ],
    limits: [
      'Food.com does not publish vitamins and minerals. Some recipes show values estimated from their ingredients (see the next topic), most have none, so these needs are never meal plan targets, and a day is said to reach a need only when its known part does.',
      'The values are for healthy people eating a typical North American mixed diet and do not cover pregnancy or breastfeeding. The notes on training, weight loss and body fat come from a position paper for athletes, so they are general advice and do not change the numbers.',
    ],
    sources: [
      'dri_vitamins', 'dri_elements', 'thomas2016', 'medlineplus_potassium', 'medlineplus_high_potassium',
      'medlineplus_vitamins', 'medlineplus_iron_deficiency',
    ],
  },
  {
    id: 'recipe-micronutrients',
    title: 'Estimated vitamins and minerals of a recipe',
    formula: 'Sum over the ingredient lines of grams × nutrient per 100 g of the matched USDA food ÷ 100, × cooking retention, ÷ servings',
    text: [
      'Each ingredient line is split into amount, unit and name, and the name is matched to a food in USDA FoodData Central; about 950 common ingredient names were matched by hand. The amounts are converted to grams with the USDA portion weights.',
      'The grams are then adjusted, within limits, so that the recipe’s calories, fat, saturated fat, cholesterol, sodium, carbohydrate, fibre, sugar and protein come close to the values Food.com publishes. Values are shown only when every one of these that could be used (at least six) agrees within 15% and every ingredient line with an amount was matched. Lines for things that are not eaten (skewers, foil, tea bags, leaves taken out before serving) or that only add a few drops of colouring or flavouring are left out.',
      'Vitamins lost in cooking are reduced with the USDA retention factors for the cooking method named in the steps (fried, baked, boiled, broiled or cooked).',
      'When Food.com gives no number of servings but the yield starts with a number (for example “24 cookies” or “3 dozen”), its values are per unit of that number (one cookie, one dozen), and so are these estimates.',
    ],
    limits: [
      'These are estimates, not measurements. In a held-out test on recipes that passed the check, the estimate of a hidden published nutrient (sodium) was off by a median of about 9–11%, depending on the group of recipes; the other vitamins and minerals have no published values to compare with, so their error is not known.',
      'Only about one recipe in five has all values; a nutrient is shown as not known when the matched foods do not give it. USDA values are averages, not those of a brand.',
      'Meal plans use these values only to prefer some dishes over others (see the previous topic).',
    ],
    sources: ['usda_fdc', 'usda_retention'],
  },
  {
    id: 'side-foods',
    title: 'Side foods in a meal plan',
    formula: 'Dishes: 90% of the daily calories and of every target; side foods: the remaining 10%',
    text: [
      'A meal plan keeps about 10% of each day’s calories for one or two side foods (fruit, yogurt, milk, almond or soy milk, nuts, seeds, raw or cooked vegetables, cooked leafy greens, mushrooms exposed to UV light, tofu, eggs, canned or cooked fish), taken from a list of 95 foods in USDA FoodData Central with their USDA portion sizes. Each food comes in 0.5 to 2 portions.',
      'They are chosen after the dishes: first so that the whole day stays within ±5% of its calories and within its other targets, then so that they add as much as possible of the vitamins and minerals the dishes lack (by the needs for your sex and age), never going over a safe upper limit. A food is suggested on at most 2 days of a plan. Foods your dietary choices or excluded ingredients rule out are left out.',
      'Each side food may list up to two others to eat instead: they give at least 90% of what it adds (each nutrient at least 70%), keep the day within its targets, and may be up to 3 portions. When the day has a second side food, an alternative may also ask for more portions of it (up to 3) to keep the day’s calories; the same rules apply to the pair. They are not counted in the totals.',
      'When a dish is swapped, the side foods of that day are chosen again.',
      'You can also swap one side food yourself. The new food (0.5 to 2 portions) must keep the day within ±5% of its calories (or no further off than it is), under every upper limit and on every target the day meets now; the other side food stays. Among the foods that pass, the one that adds most of the missing vitamins and minerals comes first, so it may add less than the food it replaces. Foods you swapped away do not come back until no other food passes.',
    ],
    limits: [
      'The vitamins and minerals of the dishes are known only for dishes with an estimate (see the previous topic); the others count as 0, so a side food may add more than the day needs.',
      'USDA values are averages. Vitamin D comes mostly from fortified milk, soy milk or orange juice, mushrooms exposed to UV light, eggs and fish; check the label of what you buy.',
      'In a held-out test (64 profiles × 7 days), the known part of a day met the vitamin D need on 404 of 448 days and the vitamin E need on 327 (with the earlier list of 54 foods: 285 and 218); all twelve vitamins and minerals were met on 252 days (earlier: 98).',
      'Side food photos are openly licensed photos of the food from Wikimedia Commons, one per group of similar foods; they do not show the portion or the exact product.',
      'Many side foods are cooked leafy greens, which are rich in vitamin K. People taking warfarin are advised to keep vitamin K foods steady from week to week and not to eat large amounts of leafy greens (MedlinePlus). This app does not count vitamin K, so it cannot keep it steady for you.',
    ],
    sources: ['usda_fdc', 'dri_vitamins', 'dri_elements', 'medlineplus_warfarin'],
  },
  {
    id: 'plan-check',
    title: 'How a meal plan day is checked',
    formula: 'A day is on target when its calories are within ±5% of the daily target',
    text: [
      'Protein, fat, carbohydrate, saturated fat, sodium and fibre are also compared with the ranges above, and each day shows the ones that are off.',
      'Sugar is shown with advice only; it does not count in this check. Nor do vitamins and minerals.',
    ],
    limits: [
      'The ±5% margin is our own choice, not taken from a guideline. Recipe nutrients come from Food.com data and are estimates.',
    ],
    sources: [],
  },
  {
    id: 'conditions',
    title: 'Health conditions (optional)',
    formula: 'The strictest limit of the chosen conditions replaces the general one',
    text: [
      'High blood pressure: sodium at 1,500 mg a day or less, the ideal limit of the 2025 AHA/ACC guideline. High blood lipids: saturated fat at 6% of energy or less (the 2013 AHA/ACC guideline advises 5–6% to lower LDL cholesterol). Heart disease: both limits.',
      'These three conditions also avoid red meat and sugary drinks and prefer less sugar, as the 2013 guideline advises to limit both and sweets. With high blood pressure, plans also avoid alcohol and prefer more potassium (2025 guideline), but never more potassium with kidney disease.',
      'Type 2 diabetes: 50–60% of energy from carbohydrate (at least 130 g), 20–25% from fat and 15–20% from protein, from the guideline of the Ministry of Health of Viet Nam. These ranges also replace the protein range of your goal. Plans avoid red meat, processed meat and sugary drinks (American Diabetes Association, 2027) and alcohol (the Vietnamese guideline allows at most 1–2 units), and prefer less sugar.',
      'Iron-deficiency anaemia and osteoporosis: between dishes that meet the targets equally well, plans prefer more iron and vitamin C (which helps to absorb iron), or more calcium and vitamin D. One dish counts for at most half of a daily need, and no day is taken above an upper limit for this. With anaemia, dishes with black tea are avoided too. Amounts a day aims for: calcium 1,200 mg and vitamin D 20 µg with osteoporosis (the 2022 guide advises 1,000–1,200 mg, and 800–1,000 units of vitamin D from age 50), calcium 1,200 mg after calcium oxalate stones, potassium 3,500 mg with high blood pressure, and 1.5 times the usual need for iron. No source gives an amount of iron from food, so 1.5 is our own choice. These are preferences: a day may stay below them.',
      'Lactose intolerance: dairy is left out of dishes and side foods.',
      'Gout and fatty liver: plans are made from dishes without the foods their sources say to limit. Only a day that cannot reach its targets with these dishes is made from all dishes. For gout these are alcohol, red meat, organ meats, shellfish, sardines, anchovies and sugary drinks. For fatty liver they are processed meat, alcohol and sugary drinks, and less sugar is preferred too. Side foods never include a food to limit.',
      'Calcium oxalate kidney stones: dishes and side foods with spinach, rhubarb, nuts, peanuts and wheat bran are left out, as NIDDK advises, and also sorrel and Swiss chard, which are also among the four vegetables with the most oxalate in the table of Siener 2021.',
      'Kidney stones of any type: protein at 0.8–1.0 g per kg of normal body weight a day (your own weight, or the nearest weight with a BMI of 18.5–25), from Siener 2021. That table is for calcium oxalate stones; NIDDK also advises less animal protein for calcium phosphate and uric acid stones. Dishes are made without organ meats, alcohol and sugary drinks (Siener 2021 lists both drinks as unsuitable), and for uric acid stones also without red meat, shellfish, sardines and anchovies. With calcium oxalate stones, dishes with more calcium are preferred.',
      'Chronic kidney disease, stage 3–5 without dialysis: protein at 0.7–0.8 g per kg of body weight a day. KDIGO 2024 and the Ministry of Health of Viet Nam advise about 0.8 g; the lower end is our own choice, so that a day has some room. Stage 1–2, or a stage you do not know: 1.3 g or less. This replaces the protein range of your goal and of diabetes, and carbohydrate may then go up to 65% of energy. Sodium is at most 2,000 mg, and dishes are made without processed meat, alcohol and sugary drinks. No plan is made for people on dialysis.',
      'Less potassium or phosphorus with kidney disease: only when you say that a doctor told you to. Less potassium: between dishes that meet the targets equally well, plans prefer less potassium, where a dish without a figure counts as the most. They no longer look for more potassium, and side foods have at most 200 mg as served, because the National Kidney Foundation calls a food with more than that in a portion high in potassium. Nuts, seeds, raw carrots and dried fruit are on its list, so they are never side foods here. White rice, rice noodles, pasta, white bread and applesauce are on its list of foods low in potassium. They can be side foods only with this choice, because fish, eggs and cheese alone would bring too much protein. Less phosphorus: dairy, nuts and peanuts are left out, because the Ministry of Health of Viet Nam advises against dairy and some nuts such as almonds. Leaving out every nut is our own, stricter choice.',
      'An amount of potassium from your doctor: none of the sources we read gives an amount a day in mg for everyone, so the app never sets one. When you enter it, days are made only from dishes with a figure for potassium, and the limit comes before the other targets of the day, except calories. When no such day can be made, other dishes are used, and the plan page shows which day is above the limit or has a dish without a figure. A dish you choose yourself and portions you change are not stopped, but the day is checked again. The form takes 1,000 to 5,000 mg only to catch typing errors.',
      'Acid reflux or gastritis: dishes are made without the foods NIDDK often links to reflux, which are citrus fruit, tomatoes, alcohol, chocolate, coffee and other caffeine, mint and spicy food. They do not cause symptoms in everyone. These, and the foods left out for kidney disease and stones, can remain when a day cannot reach its targets otherwise.',
      'When two conditions disagree, the strictest limit counts, and a food one condition limits is never preferred for the other. With anaemia and a condition that limits red meat, plans look for iron in dishes without it. With anaemia and kidney disease, plans also leave out red meat and organ meats in the same way. That is our own choice: the kidney guideline advises against a lot of protein, but does not name red meat.',
      'From 3 conditions, when two of them disagree, or with kidney disease, the app shows a red warning and asks you to confirm that you will see a doctor before it makes a plan. The number 3 is our own choice, not from a guideline.',
      'Calories do not change with a condition. Obesity is not in the list because your BMI already sets the goals and the protein rule.',
      'For each condition the app also lists foods to eat more of and foods to limit. The lists only repeat what the sources say, and stay empty where they name no food.',
    ],
    limits: [
      'Meeting a target is not a treatment. The plans were not tested on people with these conditions, and medicine or test results can change what you should eat.',
      'For diabetes the American Diabetes Association says that no split of carbohydrate, fat and protein is best for everyone. The Vietnamese guideline gives both 20–30% and 20–25% for fat; 20–25% meets both. It was amended in 2021, and we have not read the amendment.',
      'Without your choice, potassium and phosphorus are not adjusted for kidney disease. With overweight, 0.8 g per kg of your own weight can be more than your doctor would count.',
      'The sugar of a dish is total sugar, so fruit and milk count too. Vitamins and minerals are estimates and many dishes have none. Trans fat, refined grains and ultra-processed food have no data, so plans do not check them.',
      'A plan can still contain a dish with a food to limit, when the day cannot reach its targets without it. The plan names the food under the dish. Foods are found by the names of the ingredients, without amounts, so a little wine counts as much as a glass. The purines of a dish are not known.',
      'Leaving out all dairy is stricter than most people with lactose intolerance need, because recipes do not state their lactose. It also makes calcium and vitamin D harder to reach.',
    ],
    sources: [
      'jones2025', 'eckel2013', 'byt5481', 'ada2027', 'snook2021', 'leboff2022', 'niddk_lactose', 'kdigo2024', 'byt2388', 'niddk_ckd', 'nkf_potassium',
      'fitzgerald2020', 'easl2024', 'niddk_gerd', 'niddk_stones', 'siener2021', 'nhlbi_iron', 'niams_gout', 'niddk_gastritis', 'medlineplus_potassium',
    ],
  },
  {
    id: 'blood-type',
    title: 'Foods by blood type (optional)',
    formula: 'Points of a dish = recommended foods − foods to avoid on the list of the chosen blood type',
    text: [
      'This is off unless you choose a blood type. The list of foods comes from the appendix of a study (Wang 2014), which took it from the “blood type diet” books.',
      'It comes last. Once a plan is ready, a dish is replaced by one with more points only if no calorie or nutrition target gets worse, your food restrictions still apply, and favourite cuisines and the estimated vitamins and minerals are kept. Side foods are not chosen by this list.',
    ],
    limits: [
      'There is no scientific evidence that eating by blood type improves health. A systematic review of 1,415 references found no study of the health effects of these diets by ABO blood type (Cusack 2013). In 1,455 adults, the links between such diets and health measures did not depend on the person’s blood type (Wang 2014).',
      'The list recommends processed meat for type O. We do not count that as a plus, because it goes against general nutrition advice.',
      'Foods are found by their names in the ingredient list, without amounts, so a garnish counts as much as a main ingredient. Foods that are not on the list count as neutral.',
    ],
    sources: ['cusack2013', 'wang2014'],
  },
  {
    id: 'daily-value',
    title: '% Daily Value on recipe pages',
    formula: '% Daily Value = amount ÷ daily value × 100',
    text: [
      'Food.com gives nutrients as % Daily Value. Comparing them with the calories of the recipes shows that they match the pre-2016 US FDA label values: fat 65 g, carbohydrate 300 g, protein 50 g. For saturated fat (20 g) and sodium (2,400 mg) the values of the same set are assumed; the data could not confirm them.',
    ],
    limits: ['We found no document from Food.com that states which values it used.'],
    sources: [],
  },
];

export const TOPIC: Record<TopicId, Topic> = Object.fromEntries(TOPICS.map((topic) => [topic.id, topic])) as Record<TopicId, Topic>;

export const DISCLAIMER = 'These numbers are estimates for healthy adults aged 18–45, not medical advice. With a health condition, during pregnancy or while breastfeeding, ask a doctor or dietitian.';

/** Sources in the order they are first cited on the /methods page. */
export function citedSources(): SourceId[] {
  const out: SourceId[] = [];
  for (const topic of TOPICS) for (const id of topic.sources) if (!out.includes(id)) out.push(id);
  return out;
}

const round = (value: number, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits;
const n = (value: number, digits = 2) => num(round(value, digits), digits);

/**
 * The formulas with the person's own numbers, recalculated here exactly as the
 * Backend does. A topic is left out when the result here differs from the
 * one the API sent (the rules changed on one side only): a worked example
 * must never show another number than the page.
 */
export function workedExamples(input: HealthInput, m: HealthMetrics): Partial<Record<TopicId, string>> {
  const heightM = input.heightCm / 100;
  const bmi = input.weightKg / (heightM * heightM);
  const male = input.gender === 'male';
  const bodyFat = 1.2 * bmi + 0.23 * input.age + (male ? -16.2 : -5.4);
  const bmr = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age + (male ? 5 : -161);
  const factor = ACTIVITY_FACTORS[input.activityLevel as (typeof ACTIVITY_LEVELS)[number]];
  const tdee = bmr * factor;
  const adjustment = GOAL_ADJUSTMENT_KCAL[input.goal as (typeof GOALS)[number]];
  const raw = Math.round(tdee + adjustment);
  const floor = MINIMUM_CALORIES[input.gender as (typeof GENDERS)[number]];
  const target = Math.max(raw, floor);
  const out: Partial<Record<TopicId, string>> = {};
  // An unknown value (the API knows more than this page) gives NaN below, so nothing is shown from there on.
  if (round(bmi, 2) === m.bmi) {
    out.bmi = `${n(input.weightKg, 1)} ÷ ${n(heightM, 3)}² = ${n(bmi, 2)}`;
  }
  if (m.bodyFatPercentage !== null && round(bodyFat, 1) === m.bodyFatPercentage) {
    out['body-fat'] = `1.20 × ${n(bmi, 2)} + 0.23 × ${input.age} ${male ? '− 16.2' : '− 5.4'} = ${n(bodyFat, 1)}%`;
  }
  if (Math.round(bmr) !== m.bmrKcal) return out;
  out.bmr = `10 × ${n(input.weightKg, 1)} + 6.25 × ${n(input.heightCm, 1)} − 5 × ${input.age} ${male ? '+ 5' : '− 161'} = ${n(bmr, 2)} kcal`;
  if (Math.round(tdee) !== m.tdeeKcal) return out;
  out.tdee = `${n(bmr, 2)} × ${n(factor, 3)} = ${n(tdee, 2)} kcal`;
  if (target !== m.targetDailyCalories) return out;
  const sign = adjustment < 0 ? '−' : '+';
  const sum = `${n(tdee, 2)} ${sign} ${Math.abs(adjustment)} ≈ ${num(raw)} kcal`;
  out.target = raw < floor ? t('{sum}, raised to the minimum of {floor} kcal', { sum, floor: num(floor) }) : sum;
  const mt = m.macroTargets;
  const fatMin = round((0.2 * target) / 9);
  const fatMax = round((0.3 * target) / 9);
  if (fatMin === mt.fatG.min && fatMax === mt.fatG.max) {
    out.fat = `20% × ${num(target)} ÷ 9 ≈ ${num(fatMin)} g; 30% × ${num(target)} ÷ 9 ≈ ${num(fatMax)} g`;
  }
  const satMax = round((0.1 * target) / 9);
  if (satMax === mt.saturatedFatMaxG) out['saturated-fat'] = `10% × ${num(target)} ÷ 9 ≈ ${num(satMax)} g`;
  const fiberMin = round((FIBER_G_PER_1000_KCAL * target) / 1000);
  if (fiberMin === mt.fiberMinG) out.fiber = `14 × ${num(target)} ÷ ${num(1000)} ≈ ${num(fiberMin)} g`;
  const sugarMax = round((SUGAR_MAX_ENERGY_SHARE * target) / 4);
  if (sugarMax === mt.sugarMaxG) out.sugar = `10% × ${num(target)} ÷ 4 ≈ ${num(sugarMax)} g`;
  return out;
}
