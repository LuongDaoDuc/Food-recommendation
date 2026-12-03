"""Ingredient-level dietary screening (rules v3).

A recipe satisfies a dietary flag when, after removing known safe phrases,
none of its ingredients match the exclusion terms of that flag. Terms match
whole words with an optional plural suffix ("chicken" also matches
"chickens"). Ambiguous items such as unspecified broth, stock or bouillon
count as violations; products explicitly labelled "non-dairy", "dairy-free",
"gluten-free" or "vegan" are trusted as labelled (non-dairy toppings may still
contain caseinate). They are a screening aid, not an allergen guarantee.

v1 (the first rules, kept in RULES_V1 for before/after measurement) matched
exact words only and had no safe-phrase list. v2 adds terms found missing and
safe phrases found wrongly excluded during the frequency review of all
ingredient strings in recipes_processed.csv (see the technical report,
chapter 23).

v3 (chapter 76) only adds exclusion terms, plus safe phrases for the new terms:
all 4,206 distinct words of the 14,942 ingredient strings were read, and the
strings v2 still accepted were checked in context. Foods that usually (not
always) hold the ingredient count as violations, like v2's unspecified broth.
Known gaps, kept as in v2: margarine and dark/semi-sweet/unspecified chocolate
(dairy), oats and bouillon (gluten), bottled "salad dressing", plain noodles
and dry cake mixes (vegan), traces from shared factories. The lists were
written by Claude, not by a dietitian.
"""

import re

import pandas as pd

DIETARY_FLAGS = ('vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'nut_free')

# --------------------------------------------------------------------------
# v1 rules (exact words, no plural handling, no safe phrases)
# --------------------------------------------------------------------------
_V1_MEAT = (
    r'chicken|beef|pork|fish|shrimp|prawns?|lamb|mutton|bacon|ham|hamburger|'
    r'turkey|duck|goose|crab|lobster|meat|meatballs?|seafood|anchov\w*|'
    r'sausages?|kielbasa|pepperoni|salami|prosciutto|pancetta|chorizo|veal|'
    r'venison|bison|salmon|tuna|cod|tilapia|halibut|trout|sardines?|clams?|'
    r'mussels?|scallops?|oysters?|squid|calamari|octopus|steaks?|ribs?|'
    r'brisket|gelatin|lard|bratwurst|hot dogs?|frankfurters?|jerky|caviar|roe'
)
_V1_DAIRY = (
    r'milk|butter|buttermilk|cheese|cheddar|parmesan|mozzarella|ricotta|feta|'
    r'cream|sour cream|yogurt|yoghurt|ghee|whey|custard|half-and-half'
)
RULES_V1 = {
    'vegetarian': {'exclude': _V1_MEAT, 'safe': ()},
    'vegan': {'exclude': _V1_MEAT + '|' + _V1_DAIRY
              + r'|eggs?|egg whites?|egg yolks?|honey|mayonnaise', 'safe': ()},
    'dairy_free': {'exclude': _V1_DAIRY, 'safe': ()},
    'gluten_free': {'exclude': (
        r'flour|wheat|bread|breadcrumbs?|pasta|spaghetti|macaroni|noodles?|'
        r'barley|rye|couscous|crackers?|semolina|bulgur|soy sauce|beer|biscuits?'),
        'safe': ()},
    'nut_free': {'exclude': (
        r'almonds?|walnuts?|pecans?|cashews?|pistachios?|hazelnuts?|macadamias?|'
        r'peanuts?|peanut butter|nuts?|pine nuts?|nutella|praline|marzipan'),
        'safe': ()},
}

# --------------------------------------------------------------------------
# v2 rules
# --------------------------------------------------------------------------
_MEAT = '|'.join((
    # v1 terms
    r'chicken|beef|pork|fish|shrimp|prawn|lamb|mutton|bacon|ham|hamburger|'
    r'turkey|duck|goose|crab|lobster|meat|meatball|seafood|anchov\w*|'
    r'sausage|kielbasa|pepperoni|salami|prosciutto|pancetta|chorizo|veal|'
    r'venison|bison|salmon|tuna|cod|tilapia|halibut|trout|sardine|clam|'
    r'mussel|scallop|oyster|squid|calamari|octopus|steak|rib|'
    r'brisket|gelatin|lard|bratwurst|hot dog|frankfurter|jerky|caviar|roe',
    # added after review: compounds, cuts, other species, hidden animal products
    r'crabmeat|catfish|swordfish|monkfish|shellfish|codfish|snapper|haddock|'
    r'herring|mackerel|chuck|sirloin|sparerib|roast|pastrami|bologna|spam|'
    r'liver|liverwurst|tripe|oxtail|suet|frank|rabbit|quail|pheasant|elk|'
    r'escargot|crawfish|crayfish|demi-glace|drippings|mincemeat|meatloaf|'
    r'jell-?o|worcestershire|dashi|broth|stock|bouillon|consomme|'
    r'marshmallow(?! cream| creme| fluff)',  # gelatin
    # added after the development audit sample (seed 42)
    r'banger|bass|flounder|sole|grouper|mahi(?:[- ]mahi)?|perch|pollock|pike|'
    r'whitefish|orange roughy|walleye|carp|smelt|kipper|eel|sturgeon|surimi|lox|'
    r'hen|capon|giblet|sweetbread|foie gras|chitterling|london broil|tri-tip|'
    r'ground round|gyro|hot link|poultry',
))
# A whole ingredient (text between " | " separators) that carries an explicit
# label is trusted as labelled, e.g. "chicken-flavored vegetarian seasoning".
def _labelled(words):
    return r'[^|]*\b(?:{})\b[^|]*'.format(words)


_MEAT_SAFE = (
    _labelled(r'vegetarian|vegan|meatless|meat-free|meat substitute'),
    r'vegetable (?:broth|stock|bouillon)', r'mushroom (?:broth|stock)',
    r'(?:veggie|soy|tempeh|tofu) [\w-]+', r'imitation bacon', r'vegetable suet',
    r'oyster mushrooms?', r'coconut meat', r'poultry seasoning', r'sole of',
    r'hen of the woods',
    r'beefsteak tomato\w*', r'celery ribs?', r'hamburger buns?', r'hot dog buns?',
    r'steak sauce', r'steak seasoning', r'meat tenderizer', r'sourdough starter',
    r'stock pot', r'bouillon cup', r"frank's",
)
_DAIRY = '|'.join((
    r'milk|butter|buttermilk|cheese|cheddar|parmesan|mozzarella|ricotta|feta|'
    r'cream|sour cream|yogurt|yoghurt|ghee|whey|custard|half-and-half',
    r'mascarpone|brie|queso|paneer|kefir|curd|casein|caseinate|alfredo|bechamel|'
    r'ranch|caramel|toffee|butterscotch|fudge|cheesecake|cool whip|whipped topping|'
    r'creamer|ice cream|gelato|nougat|milky way',
))
_DAIRY_SAFE_BASE = (
    # "peanut butter chips/morsels" usually contain milk, so they stay excluded
    r'(?:peanut|almond|cashew|nut|sunflower|seed|apple|cocoa|shea|coconut|pumpkin|'
    r'soy|soynut|sesame) butter(?! chips?| morsels?)', r'butternut\w*', r'butterhead',
    r'buttercup', r'butterfl\w*', r'butterfish', r'coconut (?:milk|cream)',
    r'cream of coconut', r'(?:almond|soy|soya|rice|oat|hemp|cashew|coconut) milk',
    r'cream of tartar', _labelled(r'non-?dairy|dairy-free|dairy free|vegan'),
    r'(?:soy|soya|tofu|tofutti) [\w-]+(?: [\w-]+)?', r'butter beans?', r'butter lettuce',
    r'bean curd', r'cream soda', r'cream sherry', r'creamed honey',
    r'ranch style beans?', r'ranch-style \w+ beans?', r'caramel coloring', r'cheesecloth',
)
# Marshmallow creme has no dairy but contains egg white (not vegan).
_DAIRY_SAFE = _DAIRY_SAFE_BASE + (r'marshmallow (?:cream|creme)',)
_GLUTEN = '|'.join((
    r'flour|wheat|bread|breadcrumb|pasta|spaghetti|macaroni|noodle|'
    r'barley|rye|couscous|cracker|semolina|bulgur|soy sauce|beer|biscuit',
    r'bisquick|baking mix|pancake mix|cake mix|brownie mix|muffin mix|cornbread|'
    r'cookie|cookie dough|pizza dough|pizza crust|pie crust|pie shell|pie pastry|'
    r'pastry|phyllo|filo|wonton|egg roll|spring roll wrapper|crescent|roll|bun|'
    r'bagel|english muffin|croissant|crouton|stuffing|pretzel|breadstick|tortellini|'
    r'ravioli|gnocchi|seitan|farro|spelt|kamut|triticale|malt|malted|teriyaki|'
    r'hoisin|ale|lager|stout|wafer|graham|oreo|panko|matzo|orzo|lasagna|lasagne|'
    r'linguine|fettuccine|fettucine|penne|rigatoni|ziti|rotini|farfalle|vermicelli|'
    r'spaghettini|tagliatelle|pappardelle|ramen|udon|soba|dumpling|corn flakes|'
    r'rice krispies|bran|grape-nuts|special k|crispix|'
    # added after the development audit sample: condensed cream soups are
    # thickened with wheat flour
    r'cream of [\w -]+ soup|'
    # added after the final audit (seed 2026), not re-audited: cheese soups;
    # unspecified tortillas (same conservative rule as unspecified broth)
    r'cheese soup|tortilla',
))
_GLUTEN_SAFE = (
    r'(?:rice|brown rice|sweet rice|glutinous rice|corn|almond|coconut|tapioca|potato|'
    r'chickpea|garbanzo|garbanzo bean|bean|soy|soya|buckwheat|sorghum|millet|quinoa|teff|'
    r'arrowroot|cassava|chestnut|water chestnut|amaranth|garfava|gram|besan|hemp) flour',
    _labelled(r'gluten-free|gluten free'), r'rice noodles?', r'rice pasta',
    r'(?:bean thread|cellophane|glass|shirataki|sweet potato) noodles?',
    r'rice bran', r'rice crackers?',
    r'(?:white |yellow |blue )?corn tortillas?(?: chips?| strips?)?', r'tortilla chips?',
    r'rice vermicelli', r'spaghetti squash', r'rice paper', r'ginger ale',
    r'root beer', r'cornflour', r'egg roll wrappers? \(gluten-free\)',
)
_NUTS = '|'.join((
    r'almond|walnut|pecan|cashew|pistachio|hazelnut|macadamia|'
    r'peanut|peanut butter|nut|pine nut|nutella|praline|marzipan',
    r'pesto|chestnut|filbert|candlenut|frangelico|gianduja|nutter butter|nutmeat',
))
_NUTS_SAFE = (r'water chestnuts?', r'chestnut mushrooms?', r'butternut\w*', r'nutmeg\w*',
              r'nutritional yeast[\w ]*', r'coconut\w*', r'doughnuts?')

RULES_V2 = {
    'vegetarian': {'exclude': _MEAT, 'safe': _MEAT_SAFE},
    'vegan': {'exclude': _MEAT + '|' + _DAIRY
              + r'|egg|egg white|egg yolk|honey|mayonnaise|meringue|marshmallow',
              'safe': _MEAT_SAFE + _DAIRY_SAFE_BASE + (r'egg replacer', r'ener-g [\w -]+')},
    'dairy_free': {'exclude': _DAIRY, 'safe': _DAIRY_SAFE},
    'gluten_free': {'exclude': _GLUTEN, 'safe': _GLUTEN_SAFE},
    'nut_free': {'exclude': _NUTS, 'safe': _NUTS_SAFE},
}
# --------------------------------------------------------------------------
# v3 rules (chapter 76): v2 plus the terms below
# --------------------------------------------------------------------------
# Kept apart by food group: recommendation/ingredient_exclusion.py also uses
# them for group words such as "seafood" in excludedIngredients.
FISH_TERMS = '|'.join((
    r'fish|anchov\w*|salmon|tuna|cod|tilapia|halibut|trout|sardine|catfish|swordfish|'
    r'monkfish|codfish|snapper|haddock|herring|mackerel|bass|flounder|sole|grouper|'
    r'mahi(?:[- ]mahi)?|perch|pollock|pike|whitefish|orange roughy|walleye|carp|smelt|'
    r'kipper|eel|sturgeon|surimi|lox|caviar|roe|worcestershire|dashi',
    r'worchestershire|ahi|albacore|bangus|barramundi|basa|blackfish|bluefish|bonito|'
    r'bream|bronzino|branzino|butterfish|crappie|dory|fumet|gravlax|grenadier|haddie|'
    r'hake|hamour|kamaboko|kingfish|lumpfish|lutefisk|marlin|masago|mullet|'
    r'muskellunge|opah|opakapaka|pickerel|pilchard|plaice|pomfret|redfish|rockfish|'
    r'scrod|shark|skate|steelhead|stingray|swai|tarama|taramasalata|tobiko|turbot|'
    r'wahoo|whitebait|whiting|yellowtail|yellowfin',
    # sauces and mixes that usually hold fish
    r'nam pla|nuoc (?:nam|mam|cham)|nam som paep|bagoong|furikake|tsuyu|ponzu|kimchi|'
    r'kimchee|caesar|tapenade|puttanesca|bloody mary mix',
))
CRUSTACEAN_TERMS = (
    r'shrimp|prawn|crab|crabmeat|lobster|crawfish|crayfish|langoustine|langostino|'
    r'scampi|crevette|yabb(?:y|ie)|crabstick|crab ?stick|imitation crab\w*|sea leg|'
    r'trassi|blachan|belacan|bagoong|kimchi|kimchee|thai [\w ]*curry paste|'
    r'(?:red|green|yellow|panang|massaman) curry paste'
)
MOLLUSC_TERMS = (
    r'clam|clamato|mussel|scallop|oyster|squid|calamari|octopus|escargot|abalone|'
    r'cockle|conch|cuttlefish|geoduck|quahog|scungilli|snail|whelk'
)
SEAFOOD_SAFE = (r'oyster mushrooms?', r'sole of')
_MEAT_MORE = '|'.join((
    r'beefy|fillet|filet|tenderloin|loin|mince|cutlet|schnitzel|hock|jowl|'
    r'drippings?|schmaltz|crackling|fatback|bullion|oxo|bovril|bisto|gravox|gravy|'
    r'soup cube|casing|cold cut|pate|tongue|testicle|stomach|gelatine',
    r'andouille|mortadella|wiener|\w+wurst|chipolata|boudin|linguica|baloney|capicola|'
    r'capacola|capocollo|coppa|bresaola|sopp?ressata|speck|jamon|presunto|tasso|'
    r'cabana|kishke|haggis|antipasto mix',
    r'pig|hog|ox|boar|deer|moose|antelope|kangaroo|ostrich|squirrel|opossum|raccoon|'
    r'alligator|crocodile|terrapin|whale|shearwater|hares?|fowl|grouse|partridge|squab|'
    r'geese|dove(?! (?:milk|dark|chocolate))|pigeon(?! pea)|rattlesnake(?! bean)|'
    r"frog(?:'?s)? leg|cricket|wild game|game|goat meat",
    r'buffalo(?! (?:mozzarella|milk|wing|sauce))|marrow',
    # prepared foods normally made with meat or beef stock
    r'bolognese|chili con carne|chili with(?:out)? beans|no-bean chili|'
    r"(?:hormel|wolf brand|canned|fat-free) (?:hot )?chili\b(?! pepper)|french onion soup|"
    r'golden mushroom soup|cheddarwurst',
    # gelatin sweets, rennet, carmine
    r'gummy|gummi|candy corn|starburst|gum paste|rennet|rennin|cochineal|carmine',
))
_MEAT_V3 = '|'.join((_MEAT, FISH_TERMS, CRUSTACEAN_TERMS, MOLLUSC_TERMS, _MEAT_MORE))
_MEAT_V3_SAFE = _MEAT_SAFE + SEAFOOD_SAFE + (
    r'quorn [\w-]+', r'vegetable (?:bullion|marrow)', r'baby marrows?', r'marrow ?(?:squash|fat)\w*',
    r'gravy (?:master|browner)',
)

_DAIRY_MORE = '|'.join((
    # cheeses named without the word "cheese"
    r'appenzeller|anthotiro|asadero|asiago|bocconcini|boursin|caciocavallo|cambozola|'
    r'camembert|chevre|cheez(?:-it| whiz)?|cheesy|cheeto|colby|comte|cotija|dolcelatte|edam|'
    r'emment\w+|fontina|fontinella|fromage|gjetost|gorgonzola|gouda|grana padano|'
    r'graviera|gruyere|halloumi|haloumi|havarti|jarlsberg|kashk|kashkaval|'
    r'kefalo\w+|labneh|limburger|locatelli|manchego|manouri|mizithra|montasio|'
    r'montrachet|muenster|munster|neufchatel|ovolini|parmigiano|pecorino|pepper jack|'
    r'monterey jack|provel|provolone|quark|raclette|reblochon|reggiano|requeson|'
    r'robiola|romano(?! (?:bean|pepper|tomato))|roquefort|roka blue|scamorza|stilton|'
    r'taleggio|teleme|tilsit|velveeta|wensleydale',
    # other milk products
    r'half (?:and|&|n) half|creme(?! de |-| yvette)|crema|dulce de leche|leche|khoya|fage|'
    r'lactose(?!-free| free)|sherbe(?:t|rt)|ganache|buttercream|beurre|eggnog|lassi|'
    r'raita|tzatziki|latte|cappuccino|frappuccino|dream whip|cremora|reddi-wip|malted chocolate|'
    r'milo|ovaltine|chocolate malt powder|hot chocolate|swiss miss|baileys|amarula',
    # sauces and dressings
    r'pesto|caesar|hollandaise|bearnaise|mornay|white sauce|parma rosa',
    # white chocolate, coatings, candy
    r'white (?:baking |cooking )?chocolate|white baking bar|white (?:vanilla |baking )?chip|'
    r'vanilla (?:baking |chocolate )?chip|white morsel|almond bark|chocolate bark|'
    r'cinnamon (?:baking )?chip|cappuccino chip|candy (?:coating|melt)|'
    r'confectionary coating|candy bar|chocolate bar|chocolate kiss|kissable|'
    r"hershey'?s? (?:chocolate )?(?:bar|kiss|hug|nugget)|(?:peanut butter|miniature|dark "
    r"chocolate|white chocolate) kiss|hershey'?s hugs|m ?& ?m|snicker|butterfinger|twix|kit kat|"
    r"reese'?s|toblerone|rolo|rollo|cadbury|maltesers|whoppers|musketeers|mars bar|"
    r'nestle crunch|crunch bar|heath|skor|symphony|baby ruth|almond joy|mounds|'
    r'caramello|andes|chocolate truffle|chocolate-covered|'
    # snacks and baked goods normally made with cheese, milk or butter
    r'dorito|goldfish|shortbread|pound ?cake|brioche|crepe(?! mushroom)|'
    r'waffle(?!-| cone| bowl)|doughnut|donut|scone|panettone|stollen|croissant|'
    r'twinkie|petit beurre|buttercake',
))
_DAIRY_V3 = _DAIRY + '|' + _DAIRY_MORE
_DAIRY_MORE_SAFE = (r'soy whip', r'chocolate truffle coffee', r'amarula fruit')
_DAIRY_V3_SAFE = _DAIRY_SAFE + _DAIRY_MORE_SAFE

_GLUTEN_MORE = '|'.join((
    r'gluten|farina|freekeh|burghul|bulgar|wheatberr(?:y|ie)|wheatable|durum|tarhana|'
    r'taboule|tabouli|tabbouleh|shreddies|weet-?bix|weetabix|muesli|granola|kashi|'
    r'cereal|cheerio|(?<!rice )(?<!corn )chex',
    # breads and wrappers
    r'baguette|ciabatta|focaccia|naan|pita|lavash|chapati|roti|puri|paratha|'
    r'flatbread|flatout|boule|bolillo|challah|brioche|panettone|stollen|crumpet|muffin|'
    r'scone|sourdough|pumpernickel|(?:french|cobb|sandwich|italian|marble|sourdough) loaf|'
    r'sandwich thin|sandwich wrap|(?<![\w-] )wrap(?=s?(?: \||$))|soft taco shell|'
    r'taco salad shell|toast|melba(?! sauce)|rusk|zwieback|crispbread|wasa|crostini|'
    r'croustade|croutette|saltine|triscuit|ritz|matzo[ht]|matzah|bagel chip|corn dog|'
    r'breaded|breading|batter|battered|fish stick|fish[- ]fry|chicken nugget|tempura|'
    r'gyoza|lumpia|empanada|perog(?:y|ie)|pierog(?:i|ie|y)|strudel|turnover|'
    r'kadaifi|kataifi|konafah|fillo|croissant',
    # cakes, pastry, snacks
    r'(?!cheesecake)\w*cake(?! (?:decorat|yeast|tofu|syrup|liner))|'
    r'cheesecake(?! (?:flavor|pudding|filling|mix|frozen|nonfat))|ladyfinger|lady finger(?! banana)|'
    r'savoiardi|biscotti|amaretti\w*|anginetti|speculaas|shortbread|shortcrust|'
    r'gingersnap|gingernut|gingerbread(?!-| seasoning| spice)|brownie|doughnut|donut|'
    r'waffle(?!-)|pancake(?! syrup)|crepe(?! mushroom)|twinkie|pop[- ]tart|'
    r'dough|crust|(?:tart|patty|pasty|pastry|pizza|cannoli) shell|cannoli|streusel|'
    r'crumb topping|crumble mix|ice cream (?:cone|sandwich)|waffle (?:cone|bowl)|'
    r'sponge finger|(?:pecan|apple|pumpkin|pot) pie(?! spice| filling| mix| apple)|'
    r'pizza(?! (?:sauce|cheese|seasoning|topping|spice))',
    # pasta shapes
    r'acini di pepe|angel hair|bucatini|cannelloni|capellini|cappelletti|castellane|'
    r'cavatappi|cavatelli|conchiglie|ditali|ditalini|farfel|fideo|fusilli|gemelli|'
    r'fettuccini|fettucini|linguini|kluski|mafalda|manicotti|mostaccioli|orecchiette|'
    r'pastina|perciatelli|radiatore|rigat\w+|risoni|rosamarina|rotelle|shells and '
    r'cheese|stuffed shell|spaetzle|tagliolini|tortelloni|tortiglioni|tubett\w+|'
    r'chow mein|rice-a-roni|(?:hamburger|chicken|tuna) helper|stroganoff',
    # sauces, thickeners, soups, malt
    r'shoyu|tamari|ketjap|kecap|ponzu|tonkatsu|yakisoba|oyster sauce|roux|gravy|gravox|'
    r'bisto|oxo|white sauce|wondra|condensed[\w %&-]* soup|'
    r"campbell'?s?[\w '-]* soup|tomato soup|french[- ]fried (?:onion|onion ring)|"
    r'frozen onion ring|vegemite|marmite|brewer\'?s\'? yeast|guinness|pilsner|milo|'
    r'ovaltine|malteser|whopper|kit kat|twix|licorice(?! root)',
    # wheat-bound fish and meat substitutes
    r'surimi|crab ?stick|imitation (?:crab\w*|lobster)|crab delight|sea leg|kamaboko|'
    r'fish ball|gefilte fish|veggie (?:burger|crumble)|vegetarian (?:hamburger|burger)|'
    r'mock duck',
))
_GLUTEN_V3 = _GLUTEN + '|' + _GLUTEN_MORE
_GLUTEN_MORE_SAFE = (
    r'(?:(?:white|whole grain|brown|korean|cheddar|maple|sugar) )*rice cakes?',
    r'(?:compressed |fresh )?yeast cakes?', r'(?:rice|corn) chex(?: cereal)?',
    r'(?:sweet )?corn cakes?(?! mix)', r'potato cakes?', r'masa dough', r'waffle-\w+',
    r'tempura dipping', r'piloncillo cones?',
)
_GLUTEN_V3_SAFE = _GLUTEN_SAFE + _GLUTEN_MORE_SAFE

TREE_NUT_TERMS = '|'.join((
    r'almond|walnut|pecan|cashew|pistachio|hazelnut|macadamia|nut|pine nut|nutella|'
    r'praline|marzipan|pesto|chestnut|filbert|candlenut|frangelico|gianduja|nutmeat',
    r'pignolis?|pignolia|amaretto|amaretti\w*|disaronno|saronno|orgeat|noyaux|ratafia|'
    r'badam|frangipane|baklava|dukkah|romesco|nougat|brittle|trail mix|muesli|granola|'
    r'macaroon|biscotti|english toffee|toblerone|ferrero|heath|skor|symphony|'
    r'turtle cand(?:y|ie)|turtles|turtle chex|oatnut|mars bar',
))
PEANUT_TERMS = (
    r'peanut|groundnut|nutter butter|nuttter butter|satay|mole|snicker|butterfinger|'
    r"reese'?s|baby ruth|payday|massaman curry paste|paad thai sauce|pad thai sauce"
)
_NUTS_V3 = '|'.join((_NUTS, TREE_NUT_TERMS, PEANUT_TERMS))
NUTS_SAFE = (r'(?:soft )?coconut macaroons?',) + _NUTS_SAFE + (
    r'(?:black|dried) turtles? beans?',)

_VEGAN_MORE = '|'.join((
    r'yolk|mayo|miracle whip|aioli|remoulade|tartar sauce|thousand island|'
    r'(?:coleslaw|russian|green goddess)(?: salad)? dressing|creamy [\w ]*dressing|'
    r'avgolemono|advocaat|eggshell|drambuie|mead|bee pollen|beeswax|royal jelly|'
    r'honeycomb|spaetzle|kluski',
    # baked goods normally made with egg, milk or butter (dry mixes are not)
    r'(?:angel food|sponge|pound|layer|chocolate|white|snack|loaf|fudge) cake(?! mix)|'
    r'cake(?= layers?\b| crumbs?\b)|(?<![\w-] )cake(?=s?(?: \||$))|poundcake|ladyfinger|lady finger(?! banana)|'
    r'savoiardi|biscotti|amaretti\w*|anginetti|macaroon|brioche|challah|'
    r'pancake(?! mix| syrup)|(?<!english )muffin(?! mix)|brownie(?! mix)|cookie(?! cutter)',
))
_EGG_HONEY = r'egg|egg white|egg yolk|honey|mayonnaise|meringue|marshmallow'

# Food groups used by recommendation/ingredient_exclusion.py.
MEAT_ONLY_TERMS = _MEAT + '|' + _MEAT_MORE  # v2 terms include common fish
DAIRY_TERMS, GLUTEN_TERMS = _DAIRY_V3, _GLUTEN_V3
MEAT_SAFE, GLUTEN_SAFE = _MEAT_SAFE, _GLUTEN_SAFE + _GLUTEN_MORE_SAFE

RULES_V3 = {
    'vegetarian': {'exclude': _MEAT_V3, 'safe': _MEAT_V3_SAFE},
    'vegan': {'exclude': '|'.join((_MEAT_V3, _DAIRY_V3, _EGG_HONEY, _VEGAN_MORE)),
              'safe': _MEAT_V3_SAFE + _DAIRY_SAFE_BASE + _DAIRY_MORE_SAFE
              + (r'egg replacer', r'ener-g [\w -]+')},
    'dairy_free': {'exclude': _DAIRY_V3, 'safe': _DAIRY_V3_SAFE},
    'gluten_free': {'exclude': _GLUTEN_V3, 'safe': _GLUTEN_V3_SAFE},
    'nut_free': {'exclude': _NUTS_V3, 'safe': NUTS_SAFE},
}
RULES = RULES_V3


def _exclude_regex(pattern, plural):
    suffix = r'(?:e?s)?' if plural else ''
    return r'\b(?:{}){}\b'.format(pattern, suffix)


def _safe_regex(phrases):
    return r'\b(?:{})\b'.format('|'.join(phrases)) if phrases else None


def search_text_from_ingredients(ingredients):
    """Lower-cased ' | '-joined ingredient text used by the screening."""
    return ingredients.apply(
        lambda items: ' | '.join(str(i).lower() for i in items)
        if isinstance(items, list) else ''
    )


def dietary_flags_from_text(search_text, rules=None):
    """Return a DataFrame of booleans (True = satisfies the flag)."""
    rules = rules or RULES
    plural = rules is not RULES_V1
    flags = {}
    for flag in DIETARY_FLAGS:
        text = search_text
        safe = _safe_regex(rules[flag]['safe'])
        if safe:
            text = text.str.replace(safe, ' ', regex=True)
        flags[flag] = ~text.str.contains(
            _exclude_regex(rules[flag]['exclude'], plural), regex=True
        )
    return pd.DataFrame(flags, index=search_text.index)


def violating_ingredients(ingredients, flag, rules=None):
    """Ingredients of one recipe that break ``flag`` (for explanations/audits)."""
    rules = rules or RULES
    plural = rules is not RULES_V1
    exclude = re.compile(_exclude_regex(rules[flag]['exclude'], plural))
    safe_pattern = _safe_regex(rules[flag]['safe'])
    safe = re.compile(safe_pattern) if safe_pattern else None
    found = []
    for item in ingredients or []:
        text = str(item).lower()
        if safe:
            text = safe.sub(' ', text)
        if exclude.search(text):
            found.append(str(item))
    return found
