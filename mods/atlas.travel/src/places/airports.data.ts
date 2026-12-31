// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Airports with a three-letter code, from OurAirports (https://ourairports.com/data/), which is in the
// public domain. The copy of 31-12-2026, the ones with flights to book and the other large and medium ones.
// The town is the one it is for, by Natural Earth's towns (public domain too), not the village it is in.
// Made by a script, not written by hand. airports.ts reads it.
//
// A line is: code, name (empty when it is the town's), town, country, latitude and longitude in hundredths
// of a degree, how large it is (2 is the largest), and for a large one other names it is looked for by, if
// it has any.

export const AIRPORTS = `AAA||Anaa|PF|-1735|-14551|1
AAC||El Arish|EG|3106|3383|2
AAE|Annaba Rabah Bitat|Annaba|DZ|3683|781|2|Les Salines Airport, El Mellah Airport, Annabah
AAK|Aranuka|Buariki|KI|19|17364|0
AAL||Aalborg|DK|5709|985|2
AAM||Malamala|ZA|-2482|3154|0
AAN||Al Ain|AE|2426|5561|2
AAO||Anaco|VE|943|-6447|0
AAP|Aji Pangeran Tumenggung Pranoto|Samarinda|ID|-37|11725|1
AAQ|Anapa Vityazevo|Krasnyi Kurgan|RU|4500|3735|0
AAR||Aarhus|DK|5630|1062|2|Tirstrup
AAT|Altay Xuedu|Altay|CN|4775|8809|1
AAV|Allah Valley|Surallah|PH|637|12475|0
AAX|Romeu Zema|Araxá|BR|-1956|-4696|1
AAY||Al Ghaydah|YE|1619|5217|1
AAZ||Quezaltenango|GT|1487|-9150|0
ABA||Abakan|RU|5374|9139|2
ABB||Asaba|NG|620|667|2|Onitsha
ABC||Albacete|ES|3895|-186|0
ABD|Abadan Ayatollah Jami|Abadan|IR|3037|4823|2|Abadan Airport
ABE|Lehigh Valley|Allentown|US|4065|-7544|1
ABI||Abilene|US|3241|-9968|1
ABJ|Félix-Houphouët-Boigny|Abidjan|CI|526|-393|2
ABK||Kebri Dahar|ET|673|4424|1
ABL||Ambler|US|6711|-15786|1
ABM|Northern Peninsula|Bamaga|AU|-1095|14246|0
ABQ|Albuquerque International Sunport|Albuquerque|US|3504|-10661|2
ABR||Aberdeen|US|4545|-9842|1
ABS||Abu Simbel|EG|2238|3161|1
ABT|King Saud Bin Abdulaziz (Al Baha)|Al-Baha|SA|2030|4164|1
ABU|AA Bere Tallo (Haliwen)|Atambua|ID|-907|12490|0
ABV|Nnamdi Azikiwe|Abuja|NG|901|726|2
ABX||Albury|AU|-3607|14696|1
ABY|Southwest Georgia|Albany|US|3153|-8420|1
ABZ||Aberdeen|GB|5720|-220|2|Dyce
ACA|General Juan N. Álvarez|Acapulco|MX|1676|-9975|2
ACC|Kotoka|Accra|GH|561|-17|2
ACE|César Manrique-Lanzarote|Arrecife|ES|2895|-1361|2|Arrecife Airport
ACF|Aral Tarim|Aral|CN|4043|8126|0
ACH|Sankt Gallen Altenrhein|St. Gallen|CH|4749|956|1
ACI|Alderney|Saint Anne|GG|4971|-221|1
ACJ||Anuradhapura|LK|830|8043|0
ACK|Nantucket Memorial|Nantucket|US|4125|-7006|1
ACN||Ciudad Acuña|MX|2933|-10110|0
ACS||Achinsk|RU|5627|9058|0
ACT||Waco|US|3161|-9723|1
ACV|California Redwood Coast-Humboldt County|Arcata|US|4098|-12411|1
ACX|Xingyi Wanfenglin|Xingyi|CN|2508|10496|1
ACY||Atlantic City|US|3946|-7458|1
ACZ||Zabol|IR|3110|6154|0
ADB|Adnan Menderes|İzmir|TR|3829|2716|2
ADD|Addis Ababa Bole|Addis Ababa|ET|898|3880|2|Haile Selassie I
ADE||Aden|YE|1283|4503|2|RAF Khormaksar
ADF||Adıyaman|TR|3773|3847|1
ADI||Arandis|NA|-2246|1498|0
ADJ|Marka International (Amman Civil)|Amman|JO|3197|3599|2|King Abdullah Air Base, Amman Civil Airport
ADK||Adak|US|5188|-17664|1
ADL||Adelaide|AU|-3495|13853|2
ADP||Ampara|LK|734|8162|0
ADQ||Kodiak|US|5775|-15249|1
ADT||Ada|US|3481|-9667|0
ADU||Ardabil|IR|3833|4842|1
ADW|Joint Base Andrews|Camp Springs|US|3881|-7687|0
ADX|Leuchars Station Airfield|Leuchars|GB|5637|-287|0
ADZ|Gustavo Rojas Pinilla|San Andrés|CO|1258|-8171|2
AEB|Baise (Bose) Bama|Bose|CN|2372|10696|1
AEG|Aek Godang|Padang Sidempuan|ID|140|9943|0
AEH||Abeche|TD|1385|2084|0
AEP|Aeroparque Jorge Newbery|Buenos Aires|AR|-3456|-5842|2
AER||Sochi|RU|4345|3996|2|Adler Airport, Black Sea
AES||Ålesund|NO|6256|611|2|Vigra
AET||Allakaket|US|6655|-15262|0
AEU|Abu Musa Island|Abu Musa|IR|2588|5503|1
AEX||Alexandria|US|3133|-9255|1
AEY||Akureyri|IS|6566|-1807|2
AFA|Suboficial Ay Santiago Germano|San Rafael|AR|-3459|-6840|1
AFL|Piloto Osvaldo Marques Dias|Alta Floresta|BR|-987|-5611|1
AFW|Perot Field/Fort Worth Alliance|Fort Worth|US|3299|-9732|0
AFY|Afyon Air Base|Afyon|TR|3873|3060|0
AFZ|Sabzevar National|Sabzevar|IR|3617|5760|1
AGA|Al Massira|Agadir|MA|3032|-941|2
AGB||Augsburg|DE|4843|1093|0
AGC|Allegheny County|Pittsburgh|US|4035|-7993|0
AGE||Wangerooge|DE|5378|792|0
AGF|Agen La Garenne airport|Agen|FR|4417|59|0
AGH|Ängelholm-Helsingborg|Ängelholm|SE|5630|1285|1
AGI|Wageningen Airstrip|Wageningen|SR|584|-5667|0
AGJ||Aguni|JP|2659|12724|0
AGM|Tasiilaq Heliport|Tasiilaq|GL|6561|-3762|0
AGN|Angoon Seaplane Base|Angoon|US|5750|-13457|0
AGP|Málaga-Costa del Sol|Málaga|ES|3668|-450|2|Malaga
AGR||Agra|IN|2716|7796|1
AGS|Augusta Regional At Bush Field|Augusta|US|3337|-8196|1
AGT|Guaraní|Ciudad del Este|PY|-2546|-5484|2
AGU||Aguascalientes|MX|2170|-10232|2
AGV|Oswaldo Guevara Mujica|Acarigua|VE|955|-6924|0
AGX||Agatti|IN|1082|7218|1
AGZ||Aggeneys|ZA|-2928|1881|0
AHA|Maa Mahamaya|Ambikapur|IN|2299|8320|1
AHB||Abha|SA|1824|4266|2
AHE|Ahe|Ahe Atoll|PF|-1443|-14626|1
AHJ|Hongyuan|Ngawa|CN|3253|10235|0
AHN|Athens Ben Epps|Athens|US|3395|-8333|0
AHO|Alghero-Fertilia|Alghero|IT|4063|829|1
AHU|Cherif Al Idrissi|Al Hoceima|MA|3518|-384|1
AIA||Alliance|US|4205|-10280|1
AIN||Wainwright|US|7064|-15999|1
AIP||Adampur|IN|3143|7576|0
AIT||Aitutaki|CK|-1884|-15976|0
AIU|Enua|Atiu Island|CK|-1997|-15812|0
AJA|Ajaccio Napoléon Bonaparte airport|Ajaccio|FR|4192|880|1
AJF||Al-Jawf|SA|2978|4010|2|Al Jouf Airport, Al Jawf, Al Jawf Airport
AJI||Ağrı|TR|3966|4303|1
AJL|Lengpui|Aizawl|IN|2384|9262|1
AJN||Ouani|KM|-1213|4443|1
AJR||Arvidsjaur|SE|6559|1928|1
AJU|Aracaju - Santa Maria|Aracaju|BR|-1098|-3707|1
AJY|Mano Dayak|Agadez|NE|1697|800|0
AKA|Ankang Fuqiang|Ankang|CN|3276|10887|0
AKB||Atka|US|5222|-17421|0
AKC|Akron Fulton|Akron|US|4104|-8147|0
AKD||Akola|IN|2070|7706|0
AKF||Kufra|LY|2418|2331|1
AKH|Prince Sultan Air Base|Al Kharj|SA|2406|4758|0
AKI||Akiak|US|6090|-16123|0
AKJ||Asahikawa|JP|4367|14245|1
AKK||Akhiok|US|5694|-15418|0
AKL||Auckland|NZ|-3701|17479|2
AKN||King Salmon|US|5868|-15665|1
AKP||Anaktuvuk Pass|US|6813|-15174|1
AKR||Akure|NG|725|530|1
AKS|Gwaunaru'u|Auki|SB|-870|16068|0
AKT|RAF Akrotiri|Akrotiri|CY|3459|3299|0
AKU|Aksu Hongqipo|Aksu|CN|4126|8029|1
AKV||Akulivik|CA|6082|-7815|0
AKW|Aghajari|Omidiyeh|IR|3074|4968|0
AKX||Aktobe|KZ|5025|5720|2|Aktyubinsk Airport, Aktubinsk Airport
AKY||Sittwe|MM|2013|9287|1
ALA||Almaty|KZ|4335|7704|2|Alma Ata
ALB||Albany|US|4275|-7380|2
ALC|Alicante-Elche Miguel Hernández|Alicante|ES|3828|-56|2
ALF||Alta|NO|6998|2337|1
ALG|Houari Boumediene|Algiers|DZ|3669|321|2|Maison Blanche
ALH||Albany|AU|-3494|11781|1
ALI||Alice|US|2774|-9803|0
ALJ||Alexander Bay|ZA|-2858|1653|0
ALM|Alamogordo White Sands|Alamogordo|US|3284|-10599|0
ALN|St Louis|St. Louis|US|3889|-9005|0
ALO||Waterloo|US|4256|-9240|1
ALP||Aleppo|SY|3618|3723|2
ALR|Alexandra Aerodrome|Alexandra|NZ|-4521|16937|0
ALS|San Luis Valley|Alamosa|US|3743|-10587|1
ALW||Walla Walla|US|4609|-11829|1
ALZ|Alitak Seaplane Base|Lazy Bay|US|5690|-15425|0
AMA|Rick Husband Amarillo|Amarillo|US|3522|-10171|1
AMD|Sardar Vallabh Patel|Ahmedabad|IN|2308|7263|2
AMH||Arba Minch|ET|604|3759|1
AMM|Queen Alia|Amman|JO|3172|3599|2
AMQ|Pattimura|Ambon|ID|-371|12809|2
AMS||Amsterdam|NL|5231|476|2
AMV||Amderma|RU|6976|6156|1
AMZ|Ardmore|Manurewa|NZ|-3703|17497|0
ANB||Anniston|US|3359|-8586|0
ANC|Ted Stevens Anchorage|Anchorage|US|6118|-14999|2
AND||Anderson|US|3449|-8271|0
ANE|Angers Marcé airport|Angers|FR|4756|-31|0
ANF|Andrés Sabella Gálvez|Antofagasta|CL|-2345|-7045|2|Cerro Moreno Airport
ANG|Angoulême Brie-Champniers airport|Angoulême|FR|4573|22|0
ANI||Aniak|US|6158|-15954|1
ANK|Etimesgut Air Base|Ankara|TR|3995|3269|0
ANM||Antsirabe|MG|-1500|5032|0
ANN|Annette Island|Metlakatla|US|5504|-13157|0
ANR||Antwerp|BE|5119|446|1
ANS||Andahuaylas|PE|-1371|-7335|0
ANU|V. C. Bird|St. John's|AG|1714|-6179|2
ANV||Anvik|US|6265|-16019|1
ANX|Andøya|Andenes|NO|6930|1614|1
AOC|Leipzig-Altenburg|Leipzig|DE|5098|1251|0
AOE|Hasan Polatkan|Eskişehir|TR|3981|3052|2|Anadolu Airport
AOG|Anshan Teng'ao|Anshan|CN|4111|12285|1
AOI|Marche|Ancona|IT|4362|1336|1
AOJ||Aomori|JP|4073|14069|2
AOK|Karpathos|Karpathos Island|GR|3542|2715|1
AOL|Paso De Los Libres|Paso de los Libres|AR|-2969|-5715|0
AOO|Altoona Blair County|Altoona|US|4030|-7832|1
AOQ|Aappilattoq Heliport|Aappilattoq|GL|7289|-5560|0
AOR|Sultan Abdul Halim|Alor Satar|MY|619|10040|1
AOS|Amook Bay Seaplane Base|Amook Bay|US|5747|-15382|0
AOT|Aosta Corrado Gex|Aosta|IT|4574|737|0
APA|Centennial|Denver|US|3957|-10485|0
APF||Naples|US|2615|-8178|1
APG|Phillips Army Air Field|Aberdeen|US|3947|-7617|0
API|Gomez Nino Apiay Air Base|Apiay|CO|408|-7356|0
APJ|Ali Pulan|Burang Town|CN|3040|8113|0
APK||Apataki|PF|-1558|-14641|0
APL||Nampula|MZ|-1511|3928|2
APN|Alpena County|Alpena|US|4508|-8356|1
APO|Antonio Roldán Betancur|Carepa|CO|781|-7672|1
APW|Faleolo|Apia|WS|-1383|-17201|2
APZ||Zapala|AR|-3898|-7011|0
AQA||Araraquara|BR|-2181|-4813|1
AQG|Anqing Tianzhushan|Anqing|CN|3058|11705|1
AQI|Qaisumah-Hafar Al-Batin|Hafar al Batin|SA|2834|4613|2|Qaisumah Domestic Airport
AQJ|King Hussein|Aqaba|JO|2961|3502|2
AQP|Rodríguez Ballón|Arequipa|PE|-1634|-7157|2
ARA|Acadiana|New Iberia|US|3004|-9188|0
ARC||Arctic Village|US|6811|-14558|1
ARD|Alor Island - Mali|Kabola|ID|-813|12460|0
ARE|Antonio Nery Juarbe Pol|Arecibo|PR|1845|-6668|0
ARH|Talagi|Archangelsk|RU|6460|4072|1
ARI|Chacalluta|Arica|CL|-1835|-7034|1
ARK||Arusha|TZ|-337|3663|1
ARM||Armidale|AU|-3053|15162|1
ARN|Stockholm-Arlanda|Stockholm|SE|5965|1793|2
ART||Watertown|US|4399|-7602|1
ARU||Araçatuba|BR|-2114|-5042|1
ARW||Arad|RO|4618|2126|1
ARX|Aracati Dragão do Mar|Aracati|BR|-457|-3781|0
ARY||Ararat|AU|-3731|14299|0
ASA||Assab|ER|1307|4264|0
ASB||Ashgabat|TM|3799|5836|2
ASD||Andros Town|BS|2470|-7780|1
ASE|Aspen-Pitkin County|Aspen|US|3922|-10687|1
ASF|Astrakhan Narimanovo Boris M. Kustodiev|Astrakhan|RU|4628|4801|2|Astrahan Airport, Narimanovo Airport
ASI|RAF Ascension Island|Cat Hill|SH|-797|-1439|1
ASJ||Amami|JP|2843|12971|1
ASK||Yamoussoukro|CI|690|-537|0
ASM||Asmara|ER|1529|3891|1
ASO||Asosa|ET|1002|3459|1
ASP||Alice Springs|AU|-2381|13390|1
ASR|Kayseri Erkilet|Kayseri|TR|3877|3550|2
AST||Astoria|US|4616|-12388|0
ASU|Silvio Pettirossi|Asunción|PY|-2524|-5752|2|Luque, Stroessner
ASV|Amboseli|Ol Tukai|KE|-264|3725|1
ASW||Aswan|EG|2396|3282|2|aswan airport
ATA|Comandante FAP German Arias Graziani|Anta|PE|-935|-7760|0
ATC||Arthur's Town|BS|2463|-7567|1
ATF|Chachoán|Ambato|EC|-121|-7857|0
ATG|Minhas Air Base|Kamra|PK|3387|7240|0
ATH|Athens Eleftherios Venizelos|Athens|GR|3794|2394|2
ATK|Atqasuk Edward Burnell Sr Memorial|Atqasuk|US|7047|-15744|1
ATL|Hartsfield Jackson Atlanta|Atlanta|US|3364|-8443|2
ATM|Altamira Interstate|Altamira|BR|-325|-5225|1
ATQ|Sri Guru Ram Das Ji|Amritsar|IN|3171|7480|2
ATR||Atar|MR|2051|-1304|0
ATT||Atmautluak|US|6087|-16227|0
ATW||Appleton|US|4426|-8852|1
ATY||Watertown|US|4491|-9715|1
ATZ||Asyut|EG|2705|3101|2
AUA|Queen Beatrix|Oranjestad|AW|1250|-7001|2|Playa, Dakota Field
AUC|Santiago Perez|Arauca|CO|707|-7074|1
AUF|Auxerre Branches airport|Auxerre|FR|4785|350|0
AUG|Augusta State|Augusta|US|4432|-6980|1
AUH|Zayed|Abu Dhabi|AE|2444|5465|2
AUK||Alakanuk|US|6268|-16472|0
AUL|Aur Island|Aur Atoll|MH|815|17117|0
AUQ|Hiva Oa-Atuona|Hiva Oa Island|PF|-977|-13901|1
AUR|Aurillac airport|Aurillac|FR|4489|242|1
AUS|Austin Bergstrom|Austin|US|3020|-9766|2|Bergstrom AFB
AUU||Aurukun|AU|-1335|14172|0
AUW|Wausau Downtown|Wausau|US|4493|-8963|0
AUX||Araguaína|BR|-723|-4824|1
AVA|Anshun Huangguoshu|Anshun|CN|2626|10587|1
AVB|Aviano Air Base|Aviano|IT|4603|1260|0
AVI|Máximo Gómez|Ciro Redondo|CU|2203|-7879|0
AVK||Arvaikheer|MN|4625|10280|1
AVL||Asheville|US|3544|-8254|1
AVN|Avignon Caumont airport|Avignon|FR|4391|490|1
AVP|Wilkes-Barre/Scranton|Wilkes-Barre|US|4134|-7572|1
AVR||Amravati|IN|2081|7772|1
AVV|Melbourne Avalon|Melbourne|AU|-3804|14447|2|Lara, Geelong
AWA||Hawassa|ET|710|3840|2|Awasa
AWK|Wake Island Airfield|Wake Island|UM|1928|16664|1
AWZ|Qasem Soleimani|Ahvaz|IR|3134|4876|2|Ahwaz
AXA|Clayton J. Lloyd|The Valley|AI|1820|-6305|1
AXD|Alexandroupoli Democritus|Alexandroupolis|GR|4086|2596|1
AXF|Alxa Left Banner Bayanhot|Bayanhot|CN|3875|10558|1
AXJ||Amakusa|JP|3248|13016|1
AXK||Ataq|YE|1455|4683|0
AXM|El Eden|Armenia|CO|445|-7577|1
AXN|Chandler Field|Alexandria|US|4587|-9539|0
AXP||Spring Point|BS|2244|-7397|1
AXR||Arutua|PF|-1525|-14662|1
AXT||Akita|JP|3962|14022|1
AXU||Axum|ET|1415|3877|1
AYJ|Maharshi Valmiki|Faizabad|IN|2675|8216|1
AYO|Juan de Ayolas National|Ayolas|PY|-2737|-5685|0
AYP|Air Force Colonel Alfredo Mendivil Duarte|Ayacucho|PE|-1315|-7420|1
AYQ|Ayers Rock Connellan|Yulara|AU|-2519|13098|1
AYT||Antalya|TR|3690|3080|2
AYX|Teniente General Gerardo Pérez Pinedo|Atalaya|PE|-1073|-7377|0
AZA|Mesa Gateway|Mesa|US|3331|-11165|1
AZD|Shahid Sadooghi|Yazd|IR|3190|5428|1
AZI|Al Bateen Executive|Abu Dhabi|AE|2443|5446|0
AZN||Andijan|UZ|4073|7229|1
AZO|Kalamazoo/Battle Creek|Kalamazoo|US|4223|-8555|1
AZR|Touat-Cheikh Sidi Mohamed Belkebir|Adrar|DZ|2784|-19|1
AZS|Samaná El Catey|Samana|DO|1927|-6974|1
BAB||Beale Air Force Base|US|3914|-12144|0
BAD|Barksdale Air Force Base|Bossier City|US|3250|-9366|0
BAF|Westfield-Barnes|Westfield|US|4216|-7272|0
BAG|Loakan|Baguio|PH|1638|12062|0
BAH|Bahrain|Manama|BH|2627|5064|2|RAF Bahrain, RAF Muharraq
BAI|Buenos Aires|Punta Arenas|CR|916|-8333|0
BAL||Batman|TR|3793|4112|1
BAQ|Ernesto Cortissoz|Barranquilla|CO|1089|-7478|2
BAR|Qionghai Bo'ao|Qionghai|CN|1914|11045|1
BAS||Ballalae|SB|-699|15589|0
BAT|Chafei Amsei|Barretos|BR|-2058|-4859|0
BAV|Baotou Donghe|Baotou|CN|4056|11000|2|Erliban
BAX|Barnaul Gherman Titov|Barnaul|RU|5336|8354|2|Barnaul West, Mikhaylovka, Novomikhaylovka
BAY|Maramureș|Baia Mare|RO|4766|2346|1
BAZ||Barcelos|BR|-98|-6292|0
BBA||Balmaceda|CL|-4592|-7169|1
BBD|Curtis Field|Brady|US|3118|-9932|0
BBG||Butaritari|KI|309|17281|0
BBI|Biju Patnaik|Bhubaneswar|IN|2025|8581|2
BBK||Kasane|BW|-1783|2517|2
BBM||Battambang|KH|1310|10322|1
BBN||Bario|MY|373|11548|1
BBO||Berbera|SO|1039|4494|1
BBQ|Burton-Nibbs|Codrington|AG|1762|-6180|1
BBR|Basse-Terre Baillif|Basse-Terre|GP|1601|-6174|0
BBS|Blackbushe|Camberley|GB|5132|-85|0
BBT||Berbérati|CF|422|1579|0
BBU|Bucharest Băneasa Aurel Vlaicu|Bucharest|RO|4450|2610|2|Bucharest City
BCA|Gustavo Rizo|Baracoa|CU|2037|-7451|1
BCD|Bacolod-Silay|Bacolod|PH|1078|12302|2
BCE||Bryce Canyon|US|3771|-11214|0
BCH||Baucau|TL|-849|12640|1
BCI||Barcaldine|AU|-2357|14530|1
BCL|Barra del Colorado|Pococi|CR|1077|-8359|0
BCM|Bacău George Enescu|Bacău|RO|4652|2691|2|Bacau
BCN|Josep Tarradellas Barcelona-El Prat|Barcelona|ES|4130|208|2|El Prat Airport, Barcelona International
BCO||Jinka|ET|575|3656|1
BCQ||Brak|LY|2765|1427|0
BCT||Boca Raton|US|2638|-8011|0
BCU|Sir Abubakar Tafawa Balewa Bauchi State|Bauchi|NG|1048|974|2|Bauchi State Airport
BCW||Benguera Island|MZ|-2185|3544|0
BDA|L.F. Wade|Hamilton|BM|3236|-6468|2|Kindley Air Force Base, Fort Bell Army Airfield
BDB||Bundaberg|AU|-2491|15232|1
BDD||Badu Island|AU|-1015|14217|0
BDE||Baudette|US|4873|-9461|0
BDH||Bandar Lengeh|IR|2653|5482|1
BDJ|Syamsudin Noor|Banjarbaru|ID|-344|11476|2|Banjarmasin
BDL|Bradley|Hartford|US|4194|-7269|2
BDM||Bandırma|TR|4032|2798|0
BDO|Husein Sastranegara|Bandung|ID|-690|10758|1
BDP||Bhadrapur|NP|2657|8808|0
BDQ||Vadodara|IN|2234|7323|2|Civil Airport Harni
BDR|Igor I Sikorsky Memorial|Bridgeport|US|4116|-7313|0
BDS||Brindisi|IT|4066|1795|2|Brindisi Salento Airport, Salento Airport
BDT||Gbadolite|CD|425|2098|1
BDU|Bardufoss|Målselv|NO|6906|1854|1
BEB|Benbecula|Balivanich|GB|5748|-736|1
BED|Laurence G Hanscom Field|Bedford|US|4247|-7129|1
BEF||Bluefields|NI|1199|-8377|1
BEG|Belgrade Nikola Tesla|Belgrade|RS|4482|2031|2|Beograd
BEJ|Kalimarau|Tanjung Redeb - Borneo Island|ID|215|11743|1
BEK|Bareilly Air Force Station|Bareilly|IN|2842|7945|1
BEL|Val de Cans/Júlio Cezar Ribeiro|Belém|BR|-138|-4848|2
BEM|Beni Mellal|Oulad Yaich|MA|3240|-632|2
BEN||Benina|LY|3210|2027|2|Benghazi, Soluch Airfield
BEP||Bellary|IN|1516|7688|0
BEQ|RAF Honington|Bury Saint Edmunds|GB|5234|77|0
BER|Berlin Brandenburg|Berlin|DE|5236|1350|2|Willy Brandt
BES|Brest Bretagne airport|Brest|FR|4845|-442|2
BET||Bethel|US|6078|-16184|1
BEU||Bedourie|AU|-2435|13946|1
BEW||Beira|MZ|-1980|3491|2
BEX|RAF Benson|Wallingford|GB|5161|-110|0
BEY|Beirut Rafic Hariri|Beirut|LB|3382|3549|2|Chaldea, Beirut Air Base
BFD||Bradford|US|4180|-7864|1
BFE||Bielefeld|DE|5196|854|0
BFF|Western Neb. Rgnl/William B. Heilig|Scottsbluff|US|4187|-10360|1
BFH|Bacacheri|Curitiba|BR|-2541|-4923|0
BFI|King County|Seattle|US|4753|-12230|1
BFJ|Bijie Feixiong|Bijie|CN|2727|10547|1
BFK|Buckley Space Force Base|Aurora|US|3970|-10475|0
BFL|Meadows Field|Bakersfield|US|3543|-11906|1
BFM|Mobile Downtown|Mobile|US|3063|-8807|0
BFN|Bram Fischer|Bloemfontein|ZA|-2909|2630|2|AFB Bloemspruit, Bloemspruit
BFO|Buffalo Range|Chiredzi|ZW|-2101|3158|0
BFP|Beaver County|Beaver Falls|US|4077|-8039|0
BFQ|Bahia Piña|Puerto Piña|PA|759|-7818|0
BFS||Belfast|GB|5466|-622|2|Aldergrove, RAF Aldergrove
BFU|Bengbu Renheji|Bengbu|CN|3285|11732|0
BFV|Buri Ram|Buriram|TH|1523|10325|1
BFX||Bafoussam|CM|554|1035|0
BFY|Bengbu Tenghu|Bengbu|CN|3317|11706|1
BGA|Palonegro|Bucaramanga|CO|713|-7318|1
BGC||Bragança|PT|4186|-671|1
BGF|Bangui M'Poko|Bangui|CF|440|1852|2
BGG||Bingöl|TR|3886|4059|1
BGI|Grantley Adams|Bridgetown|BB|1307|-5949|2|Seawell
BGK||Big Creek|BZ|1652|-8841|0
BGM|Greater Binghamton/Edwin A Link field|Binghamton|US|4221|-7598|1
BGN||Belaya Gora|RU|6856|14623|0
BGO||Bergen|NO|6029|522|2
BGR||Bangor|US|4481|-6883|1
BGW||Baghdad|IQ|3326|4423|2|Camp Sather, Al Anbar Airport
BGX|Comandante Gustavo Kraemer|Bagé|BR|-3139|-5411|0
BGY|Il Caravaggio|Bergamo|IT|4567|971|2|Milan Bergamo Airport
BHB|Hancock County-Bar Harbor|Bar Harbor|US|4445|-6836|1
BHD|George Best Belfast City|Belfast|GB|5462|-587|1
BHE|Woodbourne|Blenheim|NZ|-4152|17387|1
BHH||Bisha|SA|1998|4262|1
BHI|Comandante Espora|Bahía Blanca|AR|-3872|-6217|1
BHJ||Bhuj|IN|2329|6967|1
BHK||Bukhara|UZ|3978|6448|2|Buhara, Buxoro
BHM|Birmingham-Shuttlesworth|Birmingham|US|3356|-8675|2
BHO|Raja Bhoj|Bhopal|IN|2329|7734|2
BHQ||Broken Hill|AU|-3200|14147|1
BHR||Bharatpur|NP|2768|8443|0
BHS||Bathurst|AU|-3341|14965|1
BHU||Bhavnagar|IN|2175|7219|1
BHV||Bahawalpur|PK|2935|7172|1
BHX||Birmingham|GB|5245|-175|2
BHY|Beihai Fucheng|Beihai|CN|2154|10929|1
BIA|Bastia-Poretta International airport|Bastia|FR|4255|948|2
BID|Block Island State|Block Island|US|4117|-7158|0
BIF|Biggs Army Air Field (Fort Bliss)|Fort Bliss/El Paso|US|3185|-10638|0
BIG|Allen Army Airfield|Delta Junction Ft Greely|US|6399|-14572|0
BIH|Eastern Sierra|Bishop|US|3737|-11836|1
BIK|Frans Kaisiepo|Biak|ID|-119|13611|1
BIL|Billings Logan|Billings|US|4581|-10854|1
BIM||South Bimini|BS|2570|-7926|1
BIO||Bilbao|ES|4330|-291|2
BIQ|Biarritz Pays Basque airport|Biarritz|FR|4347|-152|1
BIR||Biratnagar|NP|2648|8726|1
BIS||Bismarck|US|4677|-10075|1
BIU||Bildudalur|IS|6564|-2355|0
BIX|Keesler Air Force Base|Biloxi|US|3041|-8892|0
BIY||Bisho|ZA|-3290|2728|0
BJA|Soummam-Abane Ramdane|Béjaïa|DZ|3671|507|2
BJB||Bojnord|IR|3749|5731|1
BJC|Rocky Mountain Metropolitan|Denver|US|3991|-10512|0
BJF||Båtsfjord|NO|7060|2969|1
BJI||Bemidji|US|4751|-9493|0
BJL||Banjul|GM|1334|-1665|2
BJM|Bujumbura Melchior Ndadaye|Bujumbura|BI|-332|2932|2
BJO||Bermejo|BO|-2277|-6431|0
BJR||Bahir Dar|ET|1161|3732|1
BJT|Bentota River Waterdrome|Bentota|LK|643|8000|0
BJV|Milas Bodrum|Bodrum|TR|3725|2766|2
BJX||Guanajuato|MX|2099|-10148|2
BJY|Batajnica Air Base|Zemun|RS|4494|2026|0
BJZ||Badajoz|ES|3889|-682|1
BKA||Baykit|RU|6168|9636|0
BKB|Nal|Bikaner|IN|2807|7321|0
BKC||Buckland|US|6598|-16115|0
BKE||Baker City|US|4484|-11781|0
BKF|Lake Brooks Seaplane Base|Katmai National Park|US|5855|-15578|0
BKG||Branson|US|3653|-9320|1
BKH|Barking Sands|Kekaha|US|2202|-15979|0
BKI||Kota Kinabalu|MY|593|11605|2|Jesselton Airfield
BKK|Suvarnabhumi|Bangkok|TH|1368|10075|2
BKL|Burke Lakefront|Cleveland|US|4152|-8168|0
BKM||Bakalalan|MY|397|11562|0
BKN||Balkanabat|TM|3968|5421|1
BKO|Modibo Keita|Bamako|ML|1253|-795|2|Senou Airport
BKQ||Blackall|AU|-2443|14543|1
BKS|Fatmawati Soekarno|Bengkulu|ID|-386|10234|1
BKW|Raleigh County Memorial|Beckley|US|3779|-8112|1
BKY|Bukavu Kavumu|Bukavu|CD|-231|2881|0
BKZ||Bukoba|TZ|-133|3182|0
BLA|General José Antonio Anzoategui|Barcelona|VE|1011|-6469|2|Puero La Cruz, Lecheria
BLB|Panamá Pacífico|Panamá City|PA|891|-7960|1
BLD||Boulder City|US|3595|-11486|1
BLE|Dala|Borlange|SE|6042|1552|1
BLF|Mercer County|Bluefield|US|3730|-8121|0
BLH||Blythe|US|3362|-11472|0
BLI||Bellingham|US|4879|-12254|1
BLJ|Batna Mostefa Ben Boulaid|Batna|DZ|3575|631|2
BLK||Blackpool|GB|5377|-303|0
BLL||Billund|DK|5574|916|2
BLN||Benalla|AU|-3655|14601|0
BLQ|Bologna Guglielmo Marconi|Bologna|IT|4454|1129|2|Guglielmo Marconi Airport, Borgo Panigale Airport
BLR|Kempegowda|Bengaluru|IN|1320|7771|2|Bangalore
BLT||Blackwater|AU|-2360|14881|0
BLV|Scott AFB/Midamerica|Belleville|US|3855|-8984|1
BLW||Beledweyne|SO|477|4524|0
BLZ|Chileka|Blantyre|MW|-1568|3497|2
BMA|Stockholm-Bromma|Stockholm|SE|5935|1794|1
BME||Broome|AU|-1795|12223|2
BMG|Monroe County|Bloomington|US|3915|-8662|0
BMI|Central Illinois|Bloomington/Normal|US|4048|-8892|1
BMK||Borkum|DE|5360|671|0
BMM||Bitam|GA|208|1149|0
BMO||Banmaw|MM|2427|9725|0
BMR||Baltrum|DE|5372|737|0
BMU|Sultan Muhammad Salahuddin|Bima|ID|-854|11869|1
BMV||Buon Ma Thuot|VN|1267|10812|1
BMW||Bordj Badji Mokhtar|DZ|2138|93|1
BMY|Île Art - Waala|Waala|NC|-1972|16366|0
BNA||Nashville|US|3612|-8668|2
BNB||Boende|CD|-29|2088|0
BND||Bandar Abbas|IR|2722|5638|2
BNE||Brisbane|AU|-2738|15312|2
BNI||Benin|NG|632|560|1
BNK|Ballina Byron Gateway|Ballina|AU|-2883|15356|1
BNN|Brønnøysund|Brønnøy|NO|6546|1222|1
BNO||Burns|US|4359|-11896|0
BNS||Barinas|VE|862|-7021|1
BNX||Banja Luka|BA|4494|1730|2|Mahovljani Airport
BNY|Bellona/Anua|Anua|SB|-1130|15980|0
BOB|Bora Bora|Motu Mute|PF|-1644|-15175|1
BOC|Bocas del Toro "Isla Colón"|Bocas del Toro|PA|934|-8225|1
BOD|Bordeaux-Mérignac|Bordeaux|FR|4483|-72|2
BOG|El Dorado|Bogota|CO|470|-7415|2|Cundinamarca
BOH||Bournemouth|GB|5078|-184|1
BOI|Boise Air Terminal/Gowen Field|Boise|US|4356|-11622|2
BOJ||Burgas|BG|4257|2752|2|Bourgas
BOM|Chhatrapati Shivaji Maharaj|Mumbai|IN|1909|7287|2|Bombay
BON|Flamingo|Kralendijk|BQ|1213|-6827|2|Bonaire
BOO||Bodø|NO|6727|1437|2
BOR|Bokeo|Ton Phueng|LA|2032|10017|1
BOS|Boston Logan|Boston|US|4236|-7101|2
BOT||Bosset|PG|-724|14111|0
BOU|Bourges airport|Bourges|FR|4706|237|0
BOY||Bobo Dioulasso|BF|1116|-433|2
BPC||Bamenda|CM|604|1012|0
BPE|Qinhuangdao Beidaihe|Qinhuangdao|CN|3967|11906|1
BPG||Barra do Garças|BR|-1586|-5239|0
BPH||Bislig|PH|820|12632|0
BPI|Miley Memorial Field|Big Piney|US|4259|-11011|0
BPL|Bole Alashankou|Bole|CN|4490|8230|1
BPM|Begumpet|Hyderabad|IN|1745|7847|0
BPN|Sultan Aji Muhammad Sulaiman Sepinggan|Balikpapan|ID|-127|11689|2|Balikpapan Airport, Sepinggan Airport, Sepinggang Airfield
BPS||Porto Seguro|BR|-1644|-3908|2
BPT|Jack Brooks|Beaumont/Port Arthur|US|2995|-9402|1
BPX|Qamdo Bangda|Bangda|CN|3055|9711|1
BPY||Besalampy|MG|-1674|4448|1
BQA|Dr. Juan C. Angara|Baler|PH|1573|12150|0
BQB|Busselton Margaret River|Busselton|AU|-3369|11540|0
BQG||Bogorodskoye|RU|5238|14045|0
BQH|London Biggin Hill|London|GB|5133|3|0
BQJ||Batagay|RU|6765|13470|0
BQK|Brunswick Golden Isles|Brunswick|US|3126|-8147|1
BQL||Boulia|AU|-2291|13990|1
BQN|Rafael Hernández|Aguadilla|PR|1849|-6713|1
BQS|Ignatyevo|Blagoveschensk|RU|5043|12742|1
BQT||Brest|BY|5211|2390|2
BQU|J F Mitchell|Bequia|VC|1299|-6126|1
BRA|Dom Ricardo Weberberger|Barreiras|BR|-1208|-4501|0
BRC|Teniente Luis Candelaria|San Carlos de Bariloche|AR|-4115|-7116|2
BRD|Brainerd Lakes|Brainerd|US|4640|-9413|1
BRE||Bremen|DE|5305|879|2
BRI|Bari Karol Wojtyła|Bari|IT|4114|1676|2|Palese Macchie Airport, Palese Airport
BRK||Bourke|AU|-3004|14595|1
BRL|Southeast Iowa|Burlington|US|4078|-9113|1
BRM|Jacinto Lara|Barquisimeto|VE|1004|-6936|2
BRN||Bern|CH|4691|750|1
BRO|Brownsville South Padre Island|Brownsville|US|2591|-9743|1
BRQ|Brno-Tuřany|Brno|CZ|4915|1669|1
BRR|Barra|Eoligarry|GB|5702|-744|1
BRS||Bristol|GB|5138|-272|2|Lulsgate Bottom
BRT|Bathurst Island|Wurrumiyanga|AU|-1176|13062|0
BRU||Brussels|BE|5090|448|2|Brussels National, Zaventem
BRW|Wiley Post Will Rogers Memorial|Utqiaġvik|US|7129|-15677|1
BRX|Maria Montez|Barahona|DO|1825|-7112|1
BSA|Bender Qassim|Bosaso|SO|1128|4914|2
BSB|Presidente Juscelino Kubitschek|Brasília|BR|-1587|-4792|2
BSC|José Celestino Mutis|Bahía Solano|CO|620|-7739|1
BSD|Baoshan Yunrui|Baoshan|CN|2505|9917|1
BSG||Bata|GQ|191|981|2
BSI|Balesin Island|Balesin|PH|1442|12204|0
BSJ||Bairnsdale|AU|-3789|14757|0
BSK|Biskra - Mohamed Khider|Biskra|DZ|3479|574|2
BSL|EuroAirport Basel-Mulhouse-Freiburg|Mulhouse|FR|4760|752|2|Basle
BSO||Basco|PH|2045|12198|1
BSR||Basra|IQ|3055|4766|2|Basrah
BSX||Pathein|MM|1682|9478|0
BSZ|Manas|Bishkek|KG|4306|7448|2|Manas Air Force Base
BTC||Batticaloa|LK|771|8168|1
BTH|Hang Nadim|Batam|ID|112|10412|2
BTI|Barter Island Long Range Radar Station|Barter Island|US|7013|-14358|1
BTJ|Sultan Iskandar Muda|Banda Aceh|ID|553|9542|2
BTK||Bratsk|RU|5637|10170|1
BTL|Battle Creek Executive|Battle Creek|US|4231|-8525|0
BTM|Bert Mooney|Butte|US|4595|-11250|1
BTR|Baton Rouge Metropolitan|Baton Rouge|US|3053|-9115|1
BTS|M. R. Štefánik|Bratislava|SK|4817|1721|2
BTT||Bettles|US|6691|-15153|0
BTU||Bintulu|MY|312|11302|1
BTV|Patrick Leahy Burlington|Burlington|US|4447|-7315|1
BTW|Bersujud|Batu Licin|ID|-341|11600|0
BTZ||Betong|TH|579|10115|0
BUA|Buka|Buka Island|PG|-542|15467|1
BUC||Burketown|AU|-1775|13953|0
BUD|Budapest Liszt Ferenc|Budapest|HU|4743|1926|2
BUF|Buffalo Niagara|Buffalo|US|4294|-7873|2
BUG||Benguela|AO|-1261|1340|0
BUI||Bokondini|ID|-368|13868|0
BUJ|Bou Saada|Ouled Sidi Brahim|DZ|3533|421|0
BUN|Gerardo Tobar López|Buenaventura|CO|382|-7699|1
BUP||Bhatinda Air Force Station|IN|3027|7476|0
BUQ|Joshua Mqabuko Nkomo|Bulawayo|ZW|-2002|2862|2
BUR|Hollywood Burbank/Bob Hope|Burbank|US|3420|-11836|2|United Airport, Union Air Terminal, Lockheed Air Terminal
BUS|Alexander Kartveli Batumi|Batumi|GE|4161|4160|2|Black Sea
BUT|Bathpalathang|Jakar|BT|2756|9075|0
BUU||Muara Bungo|ID|-154|10218|0
BUX||Bunia|CD|157|3022|1
BUZ||Bushehr|IR|2894|5083|1
BVA|Beauvais-Tillé airport|Beauvais|FR|4945|211|2
BVB|Atlas Brasil Cantanhede|Boa Vista|BR|285|-6069|1
BVC|Aristides Pereira|Boa Vista|CV|1614|-2289|2|Boa Vista Island
BVE|Brive Souillac airport|Brive|FR|4504|149|1
BVG||Berlevåg|NO|7087|2903|1
BVH|Brigadeiro Camarão|Vilhena|BR|-1269|-6010|1
BVI||Birdsville|AU|-2590|13935|1
BVJ||Bovanenkovo|RU|7032|6833|1
BVS||Breves|BR|-164|-5044|0
BVY|Beverly|Beverly / Danvers|US|4258|-7092|0
BWA|Gautam Buddha|Siddharthanagar|NP|2750|8341|2|Bhairahawa Airport
BWE|Braunschweig-Wolfsburg|Braunschweig|DE|5232|1056|0
BWF|Barrow Walney Island|Barrow-in-Furness|GB|5413|-327|0
BWG|Bowling Green Warren County|Bowling Green|US|3696|-8642|0
BWH|RMAF Butterworth Air Base|Butterworth|MY|547|10039|0
BWI|Baltimore/Washington International Thurgood Marshall|Baltimore|US|3918|-7667|2|Friendship International
BWK|Brač|Gornji Humac|HR|4328|1668|1
BWN|Brunei|Bandar Seri Begawan|BN|494|11493|2
BWO||Balakovo|RU|5186|4775|1
BWQ||Brewarrina|AU|-2998|14681|0
BWT|Wynyard|Burnie|AU|-4100|14573|1
BWU|Sydney Bankstown|Sydney|AU|-3392|15099|0
BWX||Banyuwangi|ID|-831|11434|0
BXB||Babo|ID|-253|13344|0
BXE||Bakel|SN|1485|-1247|0
BXG||Bendigo|AU|-3674|14433|0
BXH||Balkhash|KZ|4689|7500|1
BXR||Bam|IR|2908|5845|1
BXT|LNG Badak|Bontang-Borneo Island|ID|12|11748|0
BXU|Bancasi|Butuan|PH|895|12548|1
BXY|Baikonur Krayniy|Baikonur|KZ|4562|6321|2|Krayniy Airport
BYC|Yacuiba|Yacuíba|BO|-2196|-6365|0
BYH|Arkansas|Blytheville|US|3596|-8994|0
BYI||Burley|US|4254|-11377|0
BYJ||Beja|PT|3808|-793|0
BYK||Bouaké|CI|774|-507|1
BYM|Carlos Manuel de Cespedes|Bayamo|CU|2040|-7662|1
BYN||Bayankhongor|MN|4616|10070|1
BYO||Bonito|BR|-2125|-5645|0
BYR||Læsø|DK|5728|1100|0
BYS|Bicycle Lake Army Air Field|Fort Irwin/Barstow|US|3528|-11663|0
BYU|Bayreuth|Bindlach|DE|4999|1164|0
BYW||Blakely Island|US|4858|-12282|0
BZB||Bazaruto Island|MZ|-2154|3547|0
BZC|Umberto Modiano|Cabo Frio|BR|-2277|-4196|0
BZD||Balranald|AU|-3462|14358|0
BZE|Philip S. W. Goldson|Belize City|BZ|1754|-8830|2|Belize International, Ladyville
BZG|Ignacy Jan Paderewski Bydgoszcz|Bydgoszcz|PL|5310|1798|1
BZI||Balıkesir|TR|3962|2793|1
BZK||Bryansk|RU|5321|3418|0
BZL||Barisal|BD|2280|9030|1
BZN|Bozeman Yellowstone|Bozeman|US|4578|-11115|1
BZO||Bolzano|IT|4646|1133|1
BZR|Béziers Vias airport|Béziers|FR|4332|335|1
BZU|Buta Zega|Buta|CD|282|2479|0
BZV|Maya-Maya|Brazzaville|CG|-425|1525|2
BZX|Bazhong Enyang|Bazhong|CN|3174|10664|1
BZY|Bălți-Leadoveni|Bălți|MD|4784|2778|0
BZZ|RAF Brize Norton|Carterton|GB|5175|-158|0
CAB||Cabinda|AO|-560|1219|1
CAC|Coronel Adalberto Mendes da Silva|Cascavel|BR|-2500|-5350|1
CAE|Columbia Metropolitan|Columbia|US|3394|-8112|1
CAF||Carauari|BR|-487|-6690|0
CAG|Cagliari Elmas|Cagliari|IT|3925|905|2|Cagliari Airport
CAH||Cà Mau|VN|918|10518|1
CAI||Cairo|EG|3011|3140|2
CAJ||Canaima|VE|623|-6285|1
CAK|Akron Canton|Akron|US|4092|-8144|1
CAL||Campbeltown|GB|5544|-569|1
CAN|Guangzhou Baiyun|Guangzhou|CN|2339|11330|2
CAP||Cap Haitien|HT|1973|-7220|2
CAQ|Juan H White|Caucasia|CO|797|-7520|0
CAR||Caribou|US|4687|-6802|0
CAT||Cascais|PT|3872|-936|1
CAU||Caruaru|BR|-828|-3601|0
CAW|Bartolomeu Lisandro|Campos dos Goytacazes|BR|-2170|-4130|1
CAX|Carlisle Lake District|Carlisle|GB|5494|-281|0
CAY|Cayenne - Félix Eboué|Cayenne|GF|482|-5236|2|Cayenne-Rochambeau, Matoury
CAZ||Cobar|AU|-3154|14579|1
CBB|Jorge Wilsterman|Cochabamba|BO|-1742|-6618|2
CBD|Car Nicobar Air Force Base|IAF Camp|IN|915|9282|0
CBG|Cambridge City|Cambridge|GB|5221|18|0
CBH|Béchar Boudghene Ben Ali Lotfi|Béchar|DZ|3165|-227|1
CBJ||Cabo Rojo|DO|1793|-7164|0
CBL|General Tomas de Heres|Ciudad Bolivar|VE|812|-6354|0
CBM|Columbus Air Force Base|Columbus|US|3364|-8844|0
CBO|Cotabato (Awang)|Cotabato|PH|716|12421|1
CBQ|Margaret Ekpo|Calabar|NG|498|835|1
CBR||Canberra|AU|-3531|14920|1
CBT||Catumbela|AO|-1248|1349|1
CBV||Coban|GT|1547|-9041|0
CCA||Chimore|BO|-1698|-6515|0
CCC|Jardines Del Rey|Cayo Coco|CU|2246|-7833|1
CCE|Capital|New Cairo|EG|3006|3184|1
CCF|Carcassonne Salvaza|Carcassonne|FR|4322|231|1
CCH||Chile Chico|CL|-4658|-7169|0
CCJ||Calicut|IN|1114|7596|2
CCK|Cocos (Keeling) Islands|West Island|CC|-1219|9683|2
CCL||Chinchilla|AU|-2677|15062|0
CCM|Forquilhinha - Criciúma|Criciúma|BR|-2873|-4942|0
CCP|Carriel Sur|Concepcion|CL|-3677|-7306|2
CCR|Buchanan Field|Concord|US|3799|-12206|1
CCS|Maiquetía Simón Bolívar|Maiquetía|VE|1060|-6699|2|Caracas
CCU|Netaji Subhash Chandra Bose|Kolkata|IN|2265|8845|2|Calcutta, Kolkatta, Dum Dum Air Force Station
CCV||Craig Cove|VU|-1626|16792|0
CCY|Northeast Iowa|Charles City|US|4307|-9261|0
CCZ||Chub Cay|BS|2542|-7788|1
CDB||Cold Bay|US|5521|-16273|1
CDC||Cedar City|US|3770|-11310|1
CDE|Chengde Puning|Chengde|CN|4112|11807|1
CDG|Charles de Gaulle|Paris|FR|4901|255|2|Roissy Airport
CDJ||Conceição do Araguaia|BR|-835|-4930|0
CDP||Kadapa|IN|1451|7877|1
CDR||Chadron|US|4284|-10310|1
CDS||Childress|US|3443|-10029|0
CDT|Castellón-Costa Azahar|Castellón de la Plana|ES|4021|7|1
CDU|Camden|Cobbitty|AU|-3404|15069|0
CDV|Merle K (Mudhole) Smith|Cordova|US|6049|-14548|1
CEB|Mactan Cebu|Cebu|PH|1031|12398|2|Mactan Air Base, Opon Airfield
CEC|Jack Mc Namara Field|Crescent City|US|4178|-12424|1
CED||Ceduna|AU|-3213|13371|1
CEE||Cherepovets|RU|5927|3802|1
CEF|Westover Metropolitan|Chicopee|US|4219|-7253|0
CEG|Hawarden|Broughton|GB|5318|-298|0
CEI|Mae Fah Luang - Chiang Rai|Chiang Rai|TH|1995|9988|2
CEK|Kurchatov Chelyabinsk|Chelyabinsk|RU|5530|6150|2|Balandino, Balandino Airport
CEL||Canela|BR|-2937|-5083|0
CEM||Central|US|6557|-14478|0
CEN||Ciudad Obregón|MX|2739|-10983|1
CEQ|Cannes Mandelieu|Cannes|FR|4355|696|0
CER|Cherbourg Manche airport|Cherbourg|FR|4965|-147|0
CEW|Bob Sikes|Crestview|US|3078|-8652|0
CEZ||Cortez|US|3730|-10863|1
CFB||Cabo Frio|BR|-2292|-4207|0
CFE|Clermont-Ferrand Auvergne airport|Clermont-Ferrand|FR|4579|317|2
CFG|Jaime Gonzalez|Cienfuegos|CU|2215|-8041|1
CFK|Chlef Aboubakr Belkaid|Chlef|DZ|3622|134|2|Ech Cheliff Airport
CFN||Donegal|IE|5504|-834|1
CFR|Caen Carpiquet airport|Caen|FR|4918|-45|1
CFS||Coffs Harbour|AU|-3032|15312|1
CFU|Corfu Ioannis Kapodistrias|Corfu|GR|3960|1991|2
CGA|Craig Seaplane Base|Craig|US|5548|-13315|0
CGB|Várzea Grande-Marechal Rondon|Cuiabá|BR|-1565|-5612|2
CGD|Changde Taohuayuan|Changde|CN|2892|11164|1
CGF|Cuyahoga County|Cleveland|US|4157|-8149|0
CGH|Congonhas-Deputado Freitas Nobre|São Paulo|BR|-2363|-4665|2
CGI||Cape Girardeau|US|3723|-8957|1
CGJ|Kasompe|Chingola|ZM|-1257|2789|0
CGK|Soekarno-Hatta|Jakarta|ID|-613|10666|2|Cengkareng, Java
CGM|Camiguin|Mambajao|PH|925|12471|1
CGN|Cologne Bonn|Cologne|DE|5087|714|2
CGO|Zhengzhou Xinzheng|Zhengzhou|CN|3453|11385|2|Xinzheng Airport
CGP|Shah Amanat|Chattogram|BD|2225|9181|2
CGQ|Changchun Longjia|Changchun|CN|4400|12568|2
CGR||Campo Grande|BR|-2047|-5467|1
CGY|Laguindingan|Cagayan de Oro|PH|861|12446|2
CHA|Chattanooga Metropolitan|Chattanooga|US|3504|-8520|1
CHC||Christchurch|NZ|-4349|17253|2
CHE|Tallinn Linnahall Heliport|Tallinn|EE|5945|2475|0
CHG||Chaoyang|CN|4154|12043|1
CHH||Chachapoyas|PE|-620|-7786|1
CHM|FAP Lieutenant Jaime Andres de Montreuil Morales|Chimbote|PE|-915|-7852|1
CHO|Charlottesville Albemarle|Charlottesville|US|3814|-7845|1
CHQ||Chania|GR|3553|2415|2
CHR|Châteauroux Déols airport|Châteauroux|FR|4686|173|0
CHS||Charleston|US|3290|-8004|2|Charleston Air Force Base
CHT|Inia William Tuuta Memorial|Te One|NZ|-4381|-17647|1
CHU||Chuathbaluk|US|6158|-15922|0
CHX|Changuinola Captain Manuel Niño|Changuinola|PA|946|-8252|1
CHY||Choiseul Bay|SB|-671|15640|0
CIA|Ciampino-G. B. Pastine|Rome|IT|4180|1260|2
CID|The Eastern Iowa|Cedar Rapids|US|4188|-9171|1
CIF|Chifeng Yulong|Chifeng|CN|4216|11884|1
CIH|Changzhi Wangcun|Changzhi|CN|3625|11313|0
CIJ|Capitán Aníbal Arab|Cobija|BO|-1104|-6878|1
CIK||Chalkyitsik|US|6664|-14374|0
CIO|Lieutenant Colonel Carmelo Peralta National|Concepción|PY|-2344|-5743|0
CIS|Canton Island|Abariringa|KI|-277|-17171|0
CIT||Shymkent|KZ|4237|6948|2|Chimkent Airport
CIU|Chippewa County|Sault Ste. Marie|US|4624|-8446|1
CIW||Canouan|VC|1270|-6134|1
CIX|Capitán FAP José A. Quiñones González|Chiclayo|PE|-679|-7983|2
CIY||Comiso|IT|3700|1461|1
CJA|Mayor General FAP Armando Revoredo Iglesias|Cajamarca|PE|-714|-7849|1
CJB||Coimbatore|IN|1103|7704|2
CJC|El Loa|Calama|CL|-2250|-6890|1
CJJ||Cheongju|KR|3672|12750|2|Cheongju Air Base
CJL||Chitral|PK|3589|7180|1
CJM||Chumphon|TH|1071|9936|1
CJN|Nusawiru|Cijulang|ID|-772|10849|0
CJS|Abraham González|Ciudad Juárez|MX|3164|-10643|2
CJU||Jeju|KR|3351|12649|2
CJZ|Pedro Vieira Moreira|Cajazeiras|BR|-688|-3862|0
CKB|North Central West Virginia|Bridgeport|US|3930|-8023|1
CKC||Cherkasy|UA|4942|3200|0
CKD||Crooked Creek|US|6187|-15814|0
CKG|Chongqing Jiangbei|Chongqing|CN|2971|10665|2
CKH|Chokurdakh|Chokurdah|RU|7062|14790|1
CKL|Chkalovskiy Air Base|Moscow|RU|5588|3806|0
CKS|Carajás|Parauapebas|BR|-612|-5000|1
CKT||Sarakhs|IR|3650|6106|0
CKW|Christmas Creek|Christmas Creek Mine|AU|-2235|11964|0
CKX||Chicken|US|6407|-14195|0
CKY|Ahmed Sékou Touré|Conakry|GN|958|-1361|2
CKZ||Çanakkale|TR|4014|2643|1
CLD|McClellan-Palomar|Carlsbad|US|3313|-11728|1
CLE|Cleveland Hopkins|Cleveland|US|4141|-8185|2
CLJ|Avram Iancu Cluj|Cluj-Napoca|RO|4679|2369|2
CLL|Easterwood Field|College Station|US|3059|-9636|1
CLM|William R Fairchild|Port Angeles|US|4812|-12350|0
CLN|Brig. Lysias Augusto Rodrigues|Carolina|BR|-732|-4746|0
CLO|Alfonso Bonilla Aragon|Cali|CO|354|-7638|2|Palmaseca International
CLP||Clarks Point|US|5883|-15853|0
CLQ|Licenciado Miguel de la Madrid|Colima|MX|1928|-10358|1
CLT|Charlotte Douglas|Charlotte|US|3521|-8094|2
CLU||Columbus|US|3926|-8590|0
CLV|Nelson Ribeiro Guimarães|Caldas Novas|BR|-1773|-4861|0
CLY|Calvi Sainte Catherine|Calvi|FR|4253|879|1
CLZ||Calabozo|VE|892|-6742|0
CMA||Cunnamulla|AU|-2803|14562|1
CMB|Bandaranaike International Colombo|Colombo|LK|718|7988|2|RAF Negombo
CMD||Cootamundra|AU|-3462|14804|0
CME||Ciudad del Carmen|MX|1865|-9180|1
CMF|Chambéry Aix les Bains airport|Chambéry|FR|4564|588|1
CMG||Corumbá|BR|-1901|-5767|1
CMH|John Glenn Columbus|Columbus|US|4000|-8289|2
CMI|University of Illinois Willard|Urbana|US|4004|-8828|1
CMN|Mohammed V|Casablanca|MA|3337|-759|2|Casabianca, Nouasseur
CMQ||Clermont|AU|-2277|14762|0
CMR|Colmar Houssen airport|Colmar|FR|4811|736|0
CMU|Chimbu|Kundiawa|PG|-602|14497|1
CMW|Ignacio Agramonte|Camaguey|CU|2142|-7785|2
CMX|Houghton County Memorial|Hancock|US|4717|-8849|1
CNB||Coonamble|AU|-3098|14838|1
CNC||Coconut Island|AU|-1005|14307|0
CND|Mihail Kogălniceanu|Constanța|RO|4436|2849|2|Mihail Kogalniceanu
CNF|Tancredo Neves|Belo Horizonte|BR|-1964|-4397|2
CNG|Cognac-Châteaubernard (BA 709) Air Base|Cognac/Châteaubernard|FR|4566|-32|0
CNI|Changhai Dachangshandao|Dalian|CN|3927|12267|0
CNJ||Cloncurry|AU|-2067|14050|1
CNL||Sindal|DK|5750|1023|0
CNM|Cavern City Air Terminal|Carlsbad|US|3234|-10426|1
CNN||Kannur|IN|1192|7554|2
CNP||Neerlerit Inaat|GL|7074|-2265|1
CNQ||Corrientes|AR|-2745|-5876|1
CNR||Chañaral|CL|-2633|-7061|0
CNS||Cairns|AU|-1688|14575|2
CNU|Chanute Martin Johnson|Chanute|US|3767|-9549|0
CNX||Chiang Mai|TH|1877|9896|2
CNY|Canyonlands|Moab|US|3876|-10975|1
COC|Comodoro Pierrestegui|Concordia|AR|-3130|-5800|0
COD|Yellowstone|Cody|US|4452|-10902|1
COE|Coeur D'Alene|Coeur d'Alene|US|4777|-11682|0
COF|Patrick Space Force Base|Cocoa Beach|US|2823|-8061|0
COJ||Coonabarabran|AU|-3133|14927|0
COK|Cochin|Kochi|IN|1015|7640|2
COL|Coll|Coll Island|GB|5660|-662|0
CON||Concord|US|4320|-7150|0
COO|Cotonou Cadjehoun|Cotonou|BJ|636|238|2
COQ||Choibalsan|MN|4814|11465|1
COR|Ingeniero Aeronáutico Ambrosio L.V. Taravella|Cordoba|AR|-3131|-6421|2
COS||Colorado Springs|US|3881|-10470|2|Peterson SFB, Colorado Springs Airport
COU||Columbia|US|3882|-9222|1
COV|Çukurova|Tarsus|TR|3689|3507|2
CPC|Aviador C. Campos|Chapelco/San Martin de los Andes|AR|-4008|-7114|1
CPD||Coober Pedy|AU|-2904|13472|1
CPE|Ingeniero Alberto Acuña Ongay|Campeche|MX|1982|-9050|1
CPH|Copenhagen Kastrup|Copenhagen|DK|5562|1266|2
CPO|Desierto de Atacama|Copiapo|CL|-2726|-7078|1
CPR|Casper-Natrona County|Casper|US|4291|-10646|1
CPT||Cape Town|ZA|-3397|1860|2|DF Malan Airport
CPV|Presidente João Suassuna|Campina Grande|BR|-727|-3590|1
CPX|Benjamin Rivera Noriega|Culebra|PR|1831|-6530|1
CQD||Shahrekord|IR|3230|5084|0
CQF|Calais Marck|Calais|FR|5096|195|0
CQM||Ciudad Real|ES|3886|-397|0
CQW|Chongqing Xiannüshan|Wulong|CN|2947|10769|1
CRA||Craiova|RO|4432|2389|2
CRC|Santa Ana|Cartago|CO|476|-7596|0
CRD|General Enrique Mosconi|Comodoro Rivadavia|AR|-4579|-6746|2
CRE|Grand Strand|North Myrtle Beach|US|3381|-7872|0
CRG|Jacksonville Executive at Craig|Jacksonville|US|3034|-8151|0
CRI||Colonel Hill|BS|2275|-7418|1
CRK|Clark|Mabalacat|PH|1519|12056|2
CRL|Brussels South Charleroi|Charleroi|BE|5046|446|2|Gosselies Airport
CRM|Catarman National|Catarman|PH|1250|12464|1
CRP||Corpus Christi|US|2777|-9750|1
CRQ||Caravelas|BR|-1765|-3925|0
CRU|Lauriston|Carriacou Island|GD|1248|-6147|0
CRV|Crotone Sant'Anna Pythagoras|Crotone|IT|3900|1708|1
CRW|Yeager|Charleston|US|3837|-8159|1
CRZ||Türkmenabat|TM|3893|6356|2|Turkmenabad Airport, Chardzhou Airport
CSA|Colonsay Airstrip|Colonsay|GB|5606|-624|0
CSB||Caransebeş|RO|4542|2225|0
CSF|Creil Air Base|Creil|FR|4925|252|0
CSG||Columbus|US|3252|-8494|1
CSH|Solovki|Solovetsky Islands|RU|6503|3573|0
CSK||Cap Skirring|SN|1240|-1675|1
CSN|Carson|Carson City|US|3919|-11973|0
CSV|Crossville Memorial|Crossville|US|3595|-8508|0
CSW||Cabo San Lucas|MX|2295|-10994|1
CSX|Changsha Huanghua|Changsha|CN|2819|11322|2
CSY||Cheboksary|RU|5609|4735|1
CTA|Catania-Fontanarossa|Catania|IT|3747|1507|2|Lanza Di Trabie
CTB||Cut Bank|US|4861|-11238|0
CTC|Coronel Felipe Varela|Catamarca|AR|-2859|-6575|1
CTD|Alonso Valderrama|Chitré|PA|799|-8041|1
CTG|Rafael Nuñez|Cartagena|CO|1044|-7551|2
CTL||Charleville|AU|-2641|14626|1
CTM||Chetumal|MX|1850|-8833|1
CTN||Cooktown|AU|-1544|14518|1
CTS|New Chitose|Sapporo|JP|4277|14169|2
CTT||Le Castellet|FR|4325|579|0
CTU|Chengdu Shuangliu|Chengdu|CN|3056|10395|2
CUA|Ciudad Constitución National|Ciudad Constitución|MX|2505|-11161|0
CUB|Jim Hamilton L.B. Owens|Columbia|US|3397|-8100|0
CUC|Camilo Daza|Cúcuta|CO|793|-7251|1
CUE|Mariscal Lamar|Cuenca|EC|-289|-7898|1
CUF|Cuneo|Levaldigi|IT|4455|762|1
CUK||Caye Caulker|BZ|1774|-8803|1
CUL|Bachigualato Federal|Culiacán|MX|2477|-10748|2
CUM|Antonio José de Sucre|Cumaná|VE|1045|-6413|1
CUN||Cancún|MX|2104|-8687|2
CUP|General Francisco Bermúdez|Carúpano|VE|1066|-6326|1
CUQ||Coen|AU|-1376|14311|1
CUR|Hato|Willemstad|CW|1219|-6896|2
CUT||Cutral-Co|AR|-3894|-6926|0
CUU|General Roberto Fierro Villalobos|Chihuahua|MX|2870|-10596|2
CUZ|Alejandro Velasco Astete|Cusco|PE|-1354|-7194|2
CVC||Cleve|AU|-3371|13651|0
CVE||Coveñas|CO|940|-7569|0
CVG|Cincinnati Northern Kentucky|Cincinnati|US|3905|-8467|2
CVJ|General Mariano Matamoros|Temixco|MX|1883|-9926|0
CVM|General Pedro Jose Mendez|Ciudad Victoria|MX|2370|-9896|1
CVN||Clovis|US|3443|-10308|1
CVO||Corvallis|US|4450|-12329|0
CVQ||Carnarvon|AU|-2488|11367|1
CVS|Cannon Air Force Base|Clovis|US|3438|-10332|0
CVU||Corvo|PT|3967|-3111|0
CWA|Central Wisconsin|Mosinee|US|4478|-8967|1
CWB|Curitiba-Afonso Pena|Curitiba|BR|-2553|-4918|2
CWC||Chernivtsi|UA|4826|2598|0
CWJ|Cangyuan Washan|Lincang|CN|2328|9937|1
CWL||Cardiff|GB|5140|-334|2|Caerdydd, Maes Awyr Caerdydd, Rhoose, Y Rhws
CWS||Center Island|US|4849|-12283|0
CWT||Cowra|AU|-3385|14865|0
CWW||Corowa|AU|-3599|14636|0
CXA||Caicara del Orinoco|VE|763|-6616|0
CXB||Cox's Bazar|BD|2146|9196|1
CXH|Vancouver Harbour Water Aerodrome|Vancouver|CA|4929|-12312|0
CXI|Cassidy|Kiritimati|KI|199|-15735|2|Christmas Island, Banana
CXJ|Hugo Cantergiani|Caxias do Sul|BR|-2920|-5119|1
CXO|Conroe-North Houston|Houston|US|3035|-9541|0
CXP|Tunggul Wulung|Cilacap|ID|-765|10903|1
CXR||Cam Ranh|VN|1200|10922|2
CYA|Antoine-Simon|Les Cayes|HT|1827|-7379|1
CYB|Charles Kirkconnell|West End|KY|1969|-7988|1
CYC||Caye Chapel|BZ|1768|-8804|1
CYF||Chefornak|US|6014|-16428|0
CYG||Corryong|AU|-3618|14789|0
CYI||Chiayi|TW|2346|12039|1
CYM|Chatham Seaplane Base|Chatham|US|5751|-13495|0
CYO|Vilo Acuña|Cayo Largo del Sur|CU|2162|-8155|1
CYP||Calbayog|PH|1207|12455|1
CYS|Cheyenne Regional Jerry Olson Field|Cheyenne|US|4116|-10481|1
CYT||Yakataga|US|6008|-14249|0
CYU||Cuyo|PH|1086|12107|0
CYW|Captain Rogelio Castillo National|Celaya|MX|2055|-10089|0
CYX||Cherskiy|RU|6874|16134|1
CYZ|Cauayan|Cauayan City|PH|1693|12175|1
CZE|José Leonardo Chirinos|Coro|VE|1141|-6968|1
CZF|Cape Romanzof LRRS|Cape Romanzof|US|6178|-16604|0
CZH||Corozal|BZ|1838|-8841|1
CZL|Mohamed Boudiaf|Constantine|DZ|3628|662|2
CZM||Cozumel|MX|2051|-8693|2
CZS|Cruzeiro do Sul|Cruzeiro Do Sul|BR|-760|-7277|1
CZU|Las Brujas|Corozal|CO|933|-7529|1
CZX|Changzhou Benniu|Changzhou|CN|3192|11978|1
DAA|Davison Army Air Field|Fort Belvoir|US|3872|-7718|0
DAB||Daytona Beach|US|2918|-8106|1
DAC|Hazrat Shahjalal|Dhaka|BD|2384|9040|2|Zia International Airport
DAD||Da Nang|VN|1604|10820|2|Danang
DAG|Barstow Daggett|Barstow|US|3485|-11679|0
DAL|Dallas Love Field|Dallas|US|3284|-9685|2
DAM||Damascus|SY|3341|3652|2
DAN||Danville|US|3657|-7934|0
DAR|Julius Nyerere|Dar es Salaam|TZ|-687|3921|2|Mwalimu Julius K. Nyerere
DAT|Datong Yungang|Datong|CN|4006|11348|2
DAU||Daru|PG|-909|14321|1
DAV|Enrique Malek|David|PA|839|-8244|1
DAX|Dachuan|Dazhou|CN|3113|10743|0
DAY|James M. Cox Dayton|Dayton|US|3990|-8422|1
DBA||Dalbandin|PK|2888|6440|0
DBB||El Alamein|EG|3092|2846|2|Al Alamain, Al Alamayn
DBC|Baicheng Chang'an|Baicheng|CN|4551|12302|1
DBD||Dhanbad|IN|2383|8643|0
DBM||Debre Markos|ET|1032|3774|0
DBO|Dubbo City|Dubbo|AU|-3222|14857|1
DBQ||Dubuque|US|4240|-9071|1
DBR||Darbhanga|IN|2619|8592|1
DBV|Dubrovnik Ruđer Bošković|Dubrovnik|HR|4256|1827|2
DCA|Ronald Reagan Washington National|Washington|US|3885|-7704|2
DCF||Canefield|DM|1534|-6139|1
DCI|Decimomannu Air Base|Decimomannu|IT|3935|897|0
DCM|Castres Mazamet|Castres|FR|4356|229|1
DCN|RAAF Base Curtin|Derby|AU|-1758|12383|0
DCT||Duncan Town|BS|2218|-7573|0
DCY|Daocheng Yading|Garzê|CN|2932|10006|1
DDC||Dodge City|US|3776|-9997|1
DDG|Dandong Langtou|Dandong|CN|4003|12429|1
DDR|Shigatse Tingri|Xigazê|CN|2860|8680|1
DEA||Dera Ghazi Khan|PK|2996|7049|1
DEB||Debrecen|HU|4749|2162|2
DEC||Decatur|US|3983|-8887|1
DED|Dehradun Jolly Grant|Dehradun|IN|3019|7818|1
DEE|Yuzhno-Kurilsk Mendeleyevo|Yuzhno-Kurilsk|RU|4396|14568|0
DEF||Dezful|IR|3243|4840|1
DEJ|Tongren Dejiang|Tongren|CN|2812|10816|0
DEL|Indira Gandhi|New Delhi|IN|2856|7710|2|Palam Air Force Station
DEM||Dembidollo|ET|855|3486|0
DEN||Denver|US|3986|-10467|2
DET|Coleman A. Young|Detroit|US|4241|-8301|0
DEX|Nop Goliat Dekai|Dekai|ID|-486|13948|0
DEZ||Deir ez-Zor|SY|3529|4018|0
DFW|Dallas Fort Worth|Dallas|US|3290|-9704|2
DGA||Dangriga|BZ|1698|-8823|1
DGE||Mudgee|AU|-3256|14961|0
DGH||Deoghar|IN|2445|8670|0
DGO|General Guadalupe Victoria|Durango|MX|2413|-10453|1
DGT|Sibulan|Dumaguete City|PH|933|12330|1
DHA|King Abdulaziz Air Base|Dhahran|SA|2627|5015|0
DHB|Deer Harbor SPB|Deer Harbor|US|4862|-12300|0
DHF||Al Dhafra Air Base|AE|2425|5455|0
DHH|Barkol Dahe|Barkol|CN|4376|9314|0
DHM||Kangra|IN|3216|7626|1
DHN||Dothan|US|3132|-8545|1
DHR|De Kooy Airfield / Den Helder Naval Air Station|Den Helder|NL|5292|478|0
DHT||Dalhart|US|3602|-10255|0
DHX|Dhoho|Kediri|ID|-775|11195|1
DIA||Doha|QA|2526|5157|0
DIB||Dibrugarh|IN|2748|9502|1
DIE|Arrachart|Antisiranana|MG|-1235|4929|1
DIG|Diqing Shangri-La|Diqing|CN|2779|9968|1
DIJ|Dijon Longvic airport|Dijon|FR|4727|509|0
DIK|Dickinson Theodore Roosevelt|Dickinson|US|4680|-10280|1
DIL|Presidente Nicolau Lobato|Dili|TL|-855|12552|2|Komoro, Comoro Airport
DIN||Dien Bien Phu|VN|2140|10301|1
DIO|Diomede Heliport|Diomede|US|6576|-16895|0
DIR|Aba Tenna Dejazmach Yilma|Dire Dawa|ET|962|4186|2
DIS|Ngot Nzoungou|Dolisie|CG|-421|1266|0
DIU||Diu|IN|2071|7092|0
DIY||Diyarbakır|TR|3789|4020|1
DJB|Sultan Thaha|Jambi|ID|-164|10365|0
DJE|Djerba Zarzis|Zarzis|TN|3388|1078|2
DJG|Tiska Djanet|Djanet|DZ|2429|946|2|Djanet Inedbirene Airport
DJJ|Dortheys Hiyo Eluay|Jayapura|ID|-258|14052|2|Hollandia
DJO||Daloa|CI|679|-647|0
DJT|President Donald J. Trump|West Palm Beach|US|2668|-8010|2|South Florida
DKA|Umaru Musa Yar'adua|Katsina|NG|1301|766|1
DKR|Léopold Sédar Senghor|Dakar|SN|1474|-1748|0
DKS||Dikson|RU|7352|8038|0
DLA||Douala|CM|401|972|2
DLC|Dalian Zhoushuizi|Dalian|CN|3897|12154|2|Dalian Air Base
DLE|Dole Tavaux|Dole|FR|4704|543|1
DLF|Laughlin Air Force Base|Del Rio|US|2936|-10078|0
DLG||Dillingham|US|5904|-15851|1
DLH||Duluth|US|4684|-9220|1
DLI|Lien Khuong|Da Lat|VN|1175|10837|1
DLM||Dalaman|TR|3671|2879|2
DLR||Dalnerechensk|RU|4588|13374|0
DLS|Columbia Gorge|Dallesport / The Dalles|US|4562|-12117|0
DLU|Dali Fengyi|Dali|CN|2565|10032|1
DLZ||Dalanzadgad|MN|4361|10437|1
DMA|Davis Monthan Air Force Base|Tucson|US|3217|-11088|0
DMB||Taraz|KZ|4285|7130|2|Aulie Ata, Jambyl
DMD||Doomadgee|AU|-1794|13882|0
DME|Domodedovo|Moscow|RU|5541|3791|2
DMK|Don Mueang|Bangkok|TH|1391|10061|2
DMM|King Fahd|Ad Dammam|SA|2647|4980|2
DMN||Deming|US|3226|-10772|0
DMU||Dimapur|IN|2588|9377|1
DNA|Kadena Air Base|Okinawa|JP|2635|12777|0
DND||Dundee|GB|5645|-303|1
DNH|Dunhuang Mogao|Dunhuang|CN|4016|9481|2
DNK||Dnipro|UA|4836|3510|0
DNL|Daniel Field|Augusta|US|3347|-8204|0
DNQ||Deniliquin|AU|-3556|14495|0
DNR|Dinard Pleurtuit Saint-Malo airport|Dinard|FR|4859|-208|0
DNZ|Çardak|Denizli|TR|3779|2970|1
DOD||Dodoma|TZ|-617|3576|1
DOG||Dongola|SD|1915|3043|1
DOH|Hamad|Doha|QA|2527|5161|2
DOL|Deauville Normandie airport|Deauville|FR|4937|15|1
DOM|Douglas-Charles|Marigot|DM|1555|-6130|1
DOP||Dolpa|NP|2899|8282|0
DOU||Dourados|BR|-2220|-5493|0
DOV|Dover Civil Air Terminal/Dover Air Force Base|Dover|US|3913|-7547|1
DOY|Dongying Shengli|Dongying|CN|3750|11879|1
DPA|Dupage|Chicago/West Chicago|US|4191|-8825|0
DPL||Dipolog|PH|860|12334|1
DPO||Devonport|AU|-4117|14643|1
DPS|Denpasar I Gusti Ngurah Rai|Denpasar|ID|-875|11517|2|Bali
DPT||Deputatskiy|RU|6939|13989|0
DQA|Daqing Sartu|Daqing|CN|4675|12514|0
DQM||Duqm|OM|1950|5763|2
DRA|Desert Rock|Mercury|US|3662|-11603|0
DRB||Derby|AU|-1737|12366|0
DRG||Deering|US|6607|-16277|1
DRI|Beauregard|DeRidder|US|3083|-9334|0
DRJ||Drietabbetje|SR|411|-5467|0
DRN||Dirranbandi|AU|-2859|14822|0
DRO|Durango La Plata County|Durango|US|3715|-10775|1
DRP|Bicol|Legazpi|PH|1311|12368|2|Daraga
DRS||Dresden|DE|5113|1377|2
DRT||Del Rio|US|2937|-10093|0
DRV|Dharavandhoo|Baa Atoll|MV|516|7313|0
DRW||Darwin|AU|-1241|13088|2
DSD|La Désirade|Grande Anse|GP|1630|-6108|0
DSE|Kombolcha|Dessie|ET|1111|3973|0
DSI|Destin Executive|Destin|US|3040|-8647|1
DSK||Dera Ismael Khan|PK|3191|7090|0
DSM||Des Moines|US|4153|-9366|2
DSN|Ordos Ejin Horo|Ordos|CN|3949|10986|2|Dongsheng
DSO|Sondok|Sŏndŏng-ni|KP|3975|12747|1
DSS|Blaise Diagne|Dakar|SN|1467|-1707|2|diass airport
DSY|Dara Sakor|Ta Noun|KH|1091|10323|2|Krong Khemara Phoumin
DTB|Silangit|Siborong-Borong|ID|226|9899|0
DTD|Datadawai|Datadawai-Borneo Island|ID|81|11453|0
DTE||Daet|PH|1413|12298|0
DTM||Dortmund|DE|5152|761|2
DTR|Decatur Shores|Decatur|US|4850|-12281|0
DTU|Wudalianchi Dedu|Heihe|CN|4844|12613|1
DTW|Detroit Metropolitan Wayne County|Detroit|US|4221|-8335|2|Detroit Metro Airport
DUA||Durant|US|3394|-9640|0
DUB||Dublin|IE|5343|-626|2
DUD||Dunedin|NZ|-4593|17020|1
DUE||Dundo|AO|-740|2082|1
DUG|Bisbee Douglas|Douglas Bisbee|US|3146|-10960|0
DUJ|DuBois|Dubois|US|4118|-7890|1
DUM|Pinang Kampai|Dumai|ID|161|10143|1
DUR|King Shaka|Durban|ZA|-2961|3112|2|La Mercy Airport
DUS||Düsseldorf|DE|5129|677|2
DUT|Tom Madsen (Dutch Harbor)|Unalaska|US|5390|-16654|1
DVL||Devils Lake|US|4812|-9891|1
DVO|Francisco Bangoy|Davao|PH|713|12565|2
DWA||Dwangwa|MW|-1252|3413|0
DWB||Soalala|MG|-1610|4536|0
DWC|Al Maktoum|Dubai|AE|2490|5516|2|Dubai World Central
DWD|Dawadmi Domestic|Dawadmi|SA|2445|4412|1
DWO|Diyawanna Oya Seaplane Base|Sri Jayawardenepura Kotte|LK|691|7991|0
DXB||Dubai|AE|2525|5537|2
DXJ|Xiangxi Biancheng|Xiangxi|CN|2850|10952|0
DXN||Noida|IN|2818|7761|2
DXR||Danbury|US|4137|-7348|0
DYA||Dysart|AU|-2262|14836|0
DYG|Zhangjiajie Hehua|Zhangjiajie|CN|2910|11044|2|Dayong Airport
DYR|Ugolny Yuri Ryktheu|Anadyr|RU|6473|17774|1
DYS|Dyess Air Force Base|Abilene|US|3242|-9985|0
DYU||Dushanbe|TJ|3854|6882|2
DZA|Dzaoudzi Pamandzi|Dzaoudzi|YT|-1281|4528|2
DZH|Dazhou Jinya|Dazhou|CN|3105|10744|1
DZN|Zhezkazgan National|Zhezkazgan|KZ|4771|6774|2|Dzhezkazgan South
DZO|Santa Bernardina|Durazno|UY|-3336|-5650|0
EAA||Eagle|US|6478|-14115|0
EAM|Najran Domestic|Najran|SA|1761|4442|1
EAR||Kearney|US|4073|-9901|1
EAS||San Sebastián|ES|4336|-179|1
EAT|Pangborn Memorial|Wenatchee|US|4740|-12021|1
EAU|Chippewa Valley|Eau Claire|US|4487|-9148|1
EAX|Eduard Alexander Gummels|Kwatta|SR|586|-5519|1
EBA|Marina di Campo|Campo nell'Elba|IT|4276|1024|1
EBB||Entebbe|UG|4|3244|2
EBD||El-Obeid|SD|1315|3023|1
EBG||El Bagre|CO|760|-7481|0
EBH||El Bayadh|DZ|3372|109|0
EBJ||Esbjerg|DK|5553|855|1
EBL|Erbil|Arbil|IQ|3624|4395|2|Irbil, Kurdistan
EBM||El Borma|TN|3170|925|0
EBU|Saint-Étienne-Bouthéon|Saint-Étienne|FR|4554|430|0
ECG||Elizabeth City|US|3626|-7617|0
ECH||Echuca|AU|-3616|14476|0
ECN|Ercan|Nicosia|CY|3515|3351|2|Tymvou
ECP|Northwest Florida Beaches|Panama City Beach|US|3036|-8580|1
EDA|Edna Bay Seaplane Base|Edna Bay|US|5595|-13366|0
EDF|Elmendorf Air Force Base|Anchorage|US|6125|-14981|0
EDI||Edinburgh|GB|5595|-337|2
EDL||Eldoret|KE|40|3524|2
EDM|La Roche-sur-Yon Les Ajoncs|La Roche-sur-Yon|FR|4670|-138|0
EDO|Balıkesir Koca Seyit|Balıkesir|TR|3955|2701|2
EDR||Pormpuraaw|AU|-1490|14161|0
EDW|Edwards Air Force Base|Edwards|US|3491|-11789|0
EEA|Planalto Serrano|Correia Pinto|BR|-2763|-5036|0
EED||Needles|US|3477|-11462|0
EEK||Eek|US|6021|-16204|0
EEN|Dillant Hopkins|Keene|US|4290|-7227|0
EES||Berenice|EG|2398|3546|0
EFD|Ellington|Houston|US|2961|-9516|0
EFL||Kefalonia|GR|3812|2050|2|Kefallinia
EGC|Bergerac Dordogne-Périgord airport|Bergerac|FR|4483|52|1
EGE|Eagle County|Eagle|US|3964|-10692|1
EGH||El Jora|EG|3108|3415|0
EGI|Duke Field|Crestview|US|3065|-8652|0
EGL|Negele Borena Geda|Negele Borana|ET|529|3970|0
EGO||Belgorod|RU|5064|3659|0
EGS||Egilsstaðir|IS|6528|-1440|1
EGX||Egegik|US|5818|-15737|1
EHL|El Bolsón Airfield|El Bolsón|AR|-4194|-7153|0
EHM|Cape Newenham LRRS|Cape Newenham|US|5865|-16206|0
EHU|Ezhou Huahu|Ezhou|CN|3034|11504|2
EIB|Eisenach-Kindel|Hörselberg-Hainich|DE|5099|1048|0
EIE||Yeniseysk|RU|5847|9211|1
EIK||Yeysk|RU|4668|3821|0
EIL|Eielson Air Force Base|Fairbanks|US|6467|-14710|0
EIN||Eindhoven|NL|5145|537|2|Welschap Airport
EIS|Terrance B. Lettsome|Tortola|VG|1845|-6454|2|Beef Island Airport, Road Town
EJA|Yariguíes|Barrancabermeja|CO|702|-7381|1
EJH|Al Wajh Domestic|Al Wajh|SA|2620|3648|1
EJT|Enejit|Enejit Island|MH|604|17198|0
EKA|Murray Field|Eureka|US|4080|-12411|0
EKB||Ekibastuz|KZ|5159|7521|0
EKN|Elkins-Randolph County|Elkins|US|3889|-7986|0
EKO||Elko|US|4082|-11579|1
EKS||Shakhtyorsk|RU|4919|14208|0
EKT||Eskilstuna|SE|5935|1671|0
ELB|Las Flores|El Banco|CO|905|-7397|0
ELC||Elcho Island|AU|-1202|13557|1
ELD|South Arkansas|El Dorado|US|3322|-9281|1
ELF||El Fasher|SD|1361|2532|1
ELG|El Golea|El Menia|DZ|3058|286|1
ELH||North Eleuthera|BS|2548|-7668|1
ELI||Elim|US|6461|-16227|0
ELM|Elmira Corning|Elmira|US|4216|-7689|1
ELP||El Paso|US|3181|-10638|2
ELQ|Prince Naif bin Abdulaziz|Qassim|SA|2630|4377|2|Gassim
ELS|King Phalo|East London|ZA|-3304|2783|2
ELU||Guemar|DZ|3351|678|1
ELV|Elfin Cove Seaplane Base|Elfin Cove|US|5820|-13635|0
ELY||Ely|US|3930|-11484|0
EMA|East Midlands|Nottingham|GB|5283|-133|2|RAF Castle Donington
EMD||Emerald|AU|-2357|14818|1
EME||Emden|DE|5339|723|0
EMK||Emmonak|US|6279|-16449|1
EML|Emmen Air Base|Emmen|CH|4709|831|0
ENA||Kenai|US|6057|-15125|1
ENC|Nancy-Essey|Nancy|FR|4869|623|0
END|Vance Air Force Base|Enid|US|3634|-9792|0
ENE|H. Hasan Aroeboesman (Ende)|Ende|ID|-885|12166|0
ENF||Enontekio|FI|6836|2342|1
ENH|Enshi Xujiaping|Enshi|CN|3032|10949|1
ENI||El Nido|PH|1120|11942|0
ENK|Enniskillen/St Angelo|Enniskillen|GB|5440|-765|0
ENN||Nenana|US|6455|-14907|0
ENO|Teniente Ramon A. Ayub Gonzalez|Encarnación|PY|-2723|-5584|2
ENS|Twente|Enschede|NL|5228|689|0
ENT|Eniwetok|Eniwetok Atoll|MH|1134|16233|0
ENU|Akanu Ibiam|Enegu|NG|647|756|2|Enegu Airport
ENV||Wendover|US|4072|-11403|0
ENW||Kenosha|US|4260|-8793|0
ENY|Yan'an Nanniwan|Yan'an|CN|3648|10946|1
EOH|Enrique Olaya Herrera|Medellín|CO|622|-7559|1
EOI||Eday|GB|5919|-277|1
EOR||El Dorado|VE|672|-6164|0
EOZ||Elorza|VE|706|-6950|0
EPA||El Palomar|AR|-3461|-5861|0
EPL|Épinal Mirecourt|Épinal|FR|4833|607|0
EPR||Esperance|AU|-3368|12182|1
EPU||Pärnu|EE|5842|2447|1
EQS|Esquel Brigadier Antonio Parodi|Esquel|AR|-4291|-7114|1
ERC||Erzincan|TR|3971|3953|1
ERD||Berdyansk|UA|4681|3676|0
ERF|Erfurt-Weimar|Erfurt|DE|5098|1096|2|Flughafen Erfurt-Weimar
ERH|Moulay Ali Cherif|Errachidia|MA|3195|-440|1
ERI|Erie International Tom Ridge Field|Erie|US|4208|-8017|1
ERL|Erenhot Saiwusu|Erenhot|CN|4342|11209|1
ERS|Eros|Windhoek|NA|-2260|1708|1
ERZ||Erzurum|TR|3996|4117|1
ESB|Esenboğa|Ankara|TR|4013|3300|2
ESC|Delta County|Escanaba|US|4572|-8709|1
ESD|Orcas Island|Eastsound|US|4871|-12291|1
ESE||Ensenada|MX|3179|-11660|0
ESF|Esler Army Airfield / Esler|Alexandria|US|3139|-9229|0
ESG|Dr. Luis María Argaña|Mariscal Estigarribia|PY|-2205|-6062|0
ESH|Brighton City|Brighton|GB|5084|-30|0
ESK|Eskişehir Air Base|Eskişehir|TR|3978|3058|0
ESL||Elista|RU|4637|4433|1
ESM|Carlos Concha Torres|Tachina|EC|98|-7963|2|General Rivadeneira
ESR|Ricardo García Posada|El Salvador|CL|-2631|-6977|1
ESU|Essaouira-Mogador|Essaouira|MA|3140|-968|1
ETM|Ramon|Eilat|IL|2973|3501|2
ETR|Santa Rosa - Artillery Colonel Victor Larrea|Machala|EC|-344|-8000|1
ETZ|Metz-Nancy-Lorraine|Metz|FR|4898|625|1
EUA|Kaufana|Eua Island|TO|-2138|-17496|0
EUG||Eugene|US|4412|-12321|1
EUN|Laayoune Hassan I|El Aaiún|EH|2714|-1322|2
EUQ|Evelio Javier|San Jose|PH|1077|12193|0
EUX|F. D. Roosevelt|Oranjestad|BQ|1750|-6298|1
EVE|Harstad/Narvik|Harstad|NO|6849|1668|2|Evenes, Evenes Airport
EVG||Sveg|SE|6205|1442|0
EVN|Zvartnots|Yerevan|AM|4015|4440|2|Erevan Airport, Erivan Airport
EVV||Evansville|US|3804|-8753|1
EVW|Evanston-Uinta County|Evanston|US|4127|-11104|0
EVX|Évreux-Fauville (BA 105) Air Base|Fauville|FR|4903|122|0
EWB||New Bedford|US|4168|-7096|1
EWN|Coastal Carolina|New Bern|US|3507|-7704|1
EWR|Newark Liberty|Newark|US|4069|-7417|2|Manhattan, New York City
EXI|Excursion Inlet Seaplane Base|Excursion Inlet|US|5842|-13545|0
EXT||Exeter|GB|5073|-341|1
EYK||Beloyarskiy|RU|6369|6670|1
EYP|El Alcaravan - Yopal|Yopal|CO|532|-7238|1
EYW||Key West|US|2456|-8176|1
EZE|Ezeiza|Buenos Aires|AR|-3482|-5854|2
EZS||Elazığ|TR|3860|3928|1
EZV||Berezovo|RU|6392|6503|0
FAB||Farnborough|GB|5128|-78|0
FAE||Vágar|FO|6206|-728|2|Faroes
FAF|Felker Army Air Field|Newport News|US|3713|-7661|0
FAI||Fairbanks|US|6482|-14786|1
FAO|Faro - Gago Coutinho|Faro|PT|3702|-797|2
FAR|Hector|Fargo|US|4692|-9682|1
FAT|Fresno Yosemite|Fresno|US|3678|-11972|2
FAV||Fakarava|PF|-1605|-14566|1
FAY||Fayetteville|US|3499|-7888|1
FAZ||Fasa|IR|2889|5372|0
FBD||Fayzabad|AF|3712|7052|0
FBE|Paulo Abdala|Francisco Beltrão|BR|-2606|-5306|0
FBG|Simmons Army Air Field|Fort Bragg|US|3513|-7894|0
FBK|Ladd Army Airfield|Fairbanks|US|6484|-14761|0
FBM||Lubumbashi|CD|-1159|2753|2|Luano Airport
FBS|Friday Harbor Seaplane Base|Friday Harbor|US|4854|-12301|0
FCA|Glacier Park|Kalispell|US|4831|-11426|1
FCB|Ficksburg Sentraoes|Ficksburg|ZA|-2882|2791|0
FCN|Sea-|Wurster Nordseeküste|DE|5377|866|1
FCO|Rome-Fiumicino Leonardo da Vinci|Rome|IT|4180|1225|2|Rome Fiumicino Airport, Fiumicino Airport
FCS|Butts AAF (Fort Carson) Air Field|Fort Carson|US|3868|-10476|0
FDE||Førde|NO|6139|576|0
FDF|Martinique Aimé Césaire|Fort-de-France|MQ|1459|-6100|2|Le Lamentin Airport
FDH|Bodensee|Friedrichshafen|DE|4767|951|2
FDU||Bandundu|CD|-331|1738|1
FDY||Findlay|US|4101|-8367|0
FEC|João Durval Carneiro|Feira de Santana|BR|-1220|-3891|0
FEG||Fergana|UZ|4036|7175|1
FEN||Fernando de Noronha|BR|-385|-3242|1
FEZ|Fes Saïss|Fez|MA|3393|-498|2
FFD|RAF Fairford|Fairford|GB|5168|-179|0
FFO|Wright-Patterson Air Force Base|Dayton|US|3983|-8405|0
FGU||Fangatau|PF|-1582|-14089|1
FHU|Sierra Vista|Fort Huachuca / Sierra Vista|US|3159|-11035|0
FHZ||Fakahina|PF|-1599|-14016|0
FIE||Fair Isle|GB|5953|-163|0
FIH|Ndjili|Kinshasa|CD|-439|1544|2
FIZ||Fitzroy Crossing|AU|-1818|12556|1
FJR||Fujairah|AE|2511|5633|2
FKB|Karlsruhe Baden-Baden|Karlsruhe|DE|4878|808|2|Baden Airpark
FKI|Bangoka|Kisangani|CD|48|2534|2
FKJ||Fukui|JP|3614|13622|0
FKL|Venango|Franklin|US|4138|-7986|0
FKQ||Fakfak|ID|-292|13227|1
FKS||Fukushima|JP|3723|14043|1
FLA|Gustavo Artunduaga Paredes|Florencia|CO|159|-7556|1
FLG|Flagstaff Pulliam|Flagstaff|US|3514|-11167|1
FLL|Fort Lauderdale Hollywood|Fort Lauderdale|US|2607|-8015|2|South Florida
FLN|Hercílio Luz|Florianópolis|BR|-2767|-4855|2
FLO||Florence|US|3419|-7972|1
FLR||Florence|IT|4381|1120|2|Firenze, Amerigo Vespucci Airport
FLS|Flinders Island|Whitemark|AU|-4009|14799|0
FLW|Flores|Santa Cruz das Flores|PT|3946|-3113|1
FLZ|Dr. Ferdinand Lumban Tobing|Sibolga|ID|156|9889|1
FMA|Formosa National|Formosa|AR|-2621|-5823|1
FME|Fort Meade Executive|Fort Meade|US|3909|-7676|0
FMI||Kalemie|CD|-588|2925|1
FMM|Memmingen Allgau|Memmingen|DE|4799|1024|2
FMN|Four Corners|Farmington|US|3674|-10823|0
FMO|Münster Osnabrück|Münster|DE|5213|769|2
FMT|Faresmaathoda|Faresmaathodaa|MV|19|7320|0
FMY|Page Field|Fort Myers|US|2659|-8186|0
FNA|Lungi|Freetown|SL|862|-1320|2
FNB|Neubrandenburg Trollenhagen|Trollenhagen|DE|5360|1331|0
FNC|Cristiano Ronaldo|Funchal|PT|3270|-1677|2|Madeira
FND||Funadhoo|MV|616|7329|0
FNI|Nîmes-Arles-Camargue|Nîmes|FR|4376|442|1
FNJ|Pyongyang Sunan|Pyongyang|KP|3922|12567|2|North Korea, no commercial flights.
FNL|Northern Colorado|Loveland|US|4045|-10501|0
FNR|Funter Bay Seaplane Base|Funter Bay|US|5825|-13490|0
FNT|Bishop|Flint|US|4297|-8374|1
FOA|Foula Airfield|Foula|GB|6012|-205|0
FOC|Fuzhou Changle|Fuzhou|CN|2593|11967|2
FOD||Fort Dodge|US|4255|-9419|1
FOE||Topeka|US|3895|-9566|0
FOG|Foggia Gino Lisa|Foggia|IT|4143|1553|1
FOM|Foumban Nkounja|Foumban|CM|564|1075|0
FON|La Fortuna Arenal|La Fortuna|CR|1047|-8458|1
FOR|Pinto Martins|Fortaleza|BR|-378|-3853|2
FOS||Forrest|AU|-3084|12811|0
FPO|Grand Bahama|Freeport|BS|2656|-7870|2
FPR|Treasure Coast|Fort Pierce|US|2750|-8037|0
FRA|Frankfurt Main|Frankfurt|DE|5003|856|2|Frankfurt am Main, Rhein-Main Air Base, Zeppelinheim
FRB||Forbes|AU|-3336|14793|0
FRD||Friday Harbor|US|4852|-12302|1
FRE|Fera/Maringe|Fera Island|SB|-811|15958|0
FRG|Republic|East Farmingdale|US|4073|-7341|0
FRI|Marshall Army Air Field|Fort Riley|US|3905|-9676|0
FRL|Forlì-Luigi Ridolfi|Forlì|IT|4419|1207|1
FRO||Florø|NO|6158|502|1
FRS|Mundo Maya|Flores|GT|1691|-8987|1
FRW|Phillip Gaonwe Matante|Francistown|BW|-2116|2747|2
FRZ|Fritzlar Army Airfield|Fritzlar|DE|5111|929|0
FSC|Figari Sud-Corse|Figari|FR|4150|910|2
FSD||Sioux Falls|US|4359|-9674|1
FSH|Syekh Hamzah Fansyuri|Singkil|ID|227|9797|0
FSI|Henry Post Army Air Field|Fort Sill|US|3465|-9840|0
FSM||Fort Smith|US|3534|-9437|1
FSP|Saint-Pierre Pointe-Blanche|Saint-Pierre|PM|4676|-5617|1
FST|Fort Stockton Pecos County|Fort Stockton|US|3092|-10292|0
FSZ|Mount Fuji Shizuoka|Shizuoka|JP|3480|13819|2
FTA|Futuna|Futuna Island|VU|-1952|17023|0
FTE|El Calafate - Commander Armando Tola|El Calafate|AR|-5028|-7205|1
FTI|Fitiuta|Fitiuta Village|AS|-1422|-16942|0
FTK|Godman Army Air Field|Fort Knox|US|3791|-8597|0
FTU||Tôlanaro|MG|-2504|4696|1
FTW|Fort Worth Meacham|Fort Worth|US|3282|-9736|1
FTX||Owando|CG|-52|1594|0
FTY|Fulton County|Atlanta|US|3378|-8452|0
FUE||Fuerteventura|ES|2845|-1386|2
FUG|Fuyang Xiguan|Fuyang|CN|3288|11573|1
FUJ|Fukue|Goto|JP|3267|12883|1
FUK||Fukuoka|JP|3359|13045|2|Itazuke Air Base
FUN||Funafuti|TV|-852|17920|1
FUO|Foshan Shadi|Foshan|CN|2308|11307|1
FUT|Pointe Vele|Futuna Island|WF|-1431|-17807|0
FWA||Fort Wayne|US|4098|-8519|1
FWH|NAS Fort Worth JRB / Carswell Field|Fort Worth|US|3277|-9744|0
FXE|Fort Lauderdale Executive|Fort Lauderdale|US|2620|-8017|0
FYJ|Fuyuan Dongji|Fuyuan|CN|4820|13436|1
FYN|Fuyun Koktokay|Fuyun|CN|4680|8951|1
FYT||Faya-Largeau|TD|1792|1911|0
FYU||Fort Yukon|US|6657|-14525|1
FYV|Drake Field|Fayetteville|US|3601|-9417|0
GAE|Gabès Matmata|Gabès|TN|3373|992|0
GAF|Gafsa Ksar|Gafsa|TN|3442|882|0
GAJ||Yamagata|JP|3841|14037|1
GAL|Edward G. Pitka Sr|Galena|US|6474|-15694|1
GAM||Gambell|US|6377|-17173|1
GAN||Gan|MV|-69|7315|2|Addu City, Gan Airport
GAO|Mariana Grajales|Guantánamo|CU|2009|-7516|0
GAQ||Gao|ML|1625|-1|1
GAU|Lokpriya Gopinath Bordoloi|Guwahati|IN|2611|9159|2|Borjhar Airport
GAX||Gamba|GA|-279|1005|0
GAY||Gaya|IN|2474|8495|1
GBB||Gabala|AZ|4081|4773|1
GBE|Sir Seretse Khama|Gaborone|BW|-2456|2592|2
GBI||Kalaburagi|IN|1731|7697|0
GBJ|Marie-Galante|Grand-Bourg|GP|1587|-6127|1
GBT||Gorgan|IR|3691|5440|0
GBZ|Great Barrier Aerodrome|Claris|NZ|-3624|17547|0
GCC|Northeast Wyoming|Gillette|US|4435|-10554|1
GCH||Gachsaran|IR|3033|5083|1
GCI|Guernsey|Saint Peter Port|GG|4944|-260|1
GCJ|Grand Central|Midrand|ZA|-2599|2814|0
GCK||Garden City|US|3793|-10072|1
GCM|Owen Roberts|George Town|KY|1929|-8136|2|Grand Cayman
GCN|Grand Canyon National Park|Grand Canyon|US|3595|-11215|1
GDB||Gondia|IN|2153|8029|1
GDE||Gode|ET|594|4358|1
GDL||Guadalajara|MX|2052|-10331|2
GDN|Gdańsk Lech Wałęsa|Gdańsk|PL|5438|1847|2
GDO||Guasdualito|VE|721|-7076|0
GDQ||Gondar|ET|1252|3743|1
GDT|JAGS McCartney|Cockburn Town|TC|2144|-7114|1
GDV|Dawson Community|Glendive|US|4714|-10481|1
GDX|Sokol|Magadan|RU|5991|15072|1
GDZ||Gelendzhik|RU|4458|3801|1
GEA|Nouméa Magenta|Nouméa|NC|-2226|16647|1
GEC|Geçitkale Airbase|Lefkoniko|CY|3524|3372|0
GEG||Spokane|US|4762|-11753|2
GEL||Santo Ângelo|BR|-2828|-5417|1
GEM|President Obiang Nguema|Mengomeyén|GQ|168|1102|1
GEO|Cheddi Jagan|Georgetown|GY|650|-5825|2
GER|Rafael Cabrera|Nueva Gerona|CU|2183|-8278|1
GES||General Santos|PH|606|12510|2|Tambler Airport
GET||Geraldton|AU|-2880|11471|1
GEV||Gällivare|SE|6713|2081|1
GFF||Griffith|AU|-3425|14607|1
GFK||Grand Forks|US|4795|-9718|1
GFL|Floyd Bennett Memorial|Glens Falls|US|4334|-7361|0
GFN|Clarence Valley|Grafton|AU|-2975|15303|0
GFR|Granville|Bréville-sur-Mer|FR|4888|-156|0
GFY||Grootfontein|NA|-1960|1812|0
GGF||Almeirim|BR|-148|-5258|0
GGG|East Texas|Longview|US|3238|-9471|1
GGJ||Guaíra|BR|-2408|-5419|0
GGR||Garowe|SO|846|4857|0
GGS||Gobernador Gregores|AR|-4878|-7015|0
GGT|Exuma|Moss Town|BS|2356|-7588|1
GGW|Glasgow Valley County|Glasgow|US|4821|-10661|1
GHA|Noumérat - Moufdi Zakaria|Ghardaia|DZ|3238|379|1
GHB||Governor's Harbour|BS|2528|-7633|1
GHC|Great Harbour Cay|Bullocks Harbour|BS|2574|-7784|0
GHN|Guanghan|Deyang|CN|3095|10433|0
GHT||Ghat|LY|2515|1014|0
GHU||Gualeguaychu|AR|-3301|-5861|0
GHV|Brașov-Ghimbav|Brașov|RO|4571|2552|2
GIB||Gibraltar|GI|3615|-535|2
GIC||Boigu Island|AU|-923|14222|0
GID||Gitega|BI|-342|2991|1
GIG|Rio de Janeiro Galeão - Tom Jobim|Rio De Janeiro|BR|-2281|-4325|2
GIL||Gilgit|PK|3592|7433|1
GIR|Santiago Vila|Girardot|CO|428|-7480|0
GIS||Gisborne|NZ|-3866|17798|1
GIZ||Jizan|SA|1690|4259|1
GJA|La Laguna|Guanaja|HN|1645|-8591|1
GJL|Jijel Ferhat Abbas|Jijel|DZ|3679|587|2
GJM||Guajará-Mirim|BR|-1079|-6528|0
GJT||Grand Junction|US|3913|-10853|1
GKA||Goroka|PG|-608|14539|1
GKE|Geilenkirchen Air Base|Geilenkirchen|DE|5096|604|0
GKK|Kooddoo|Huvadhu Atoll|MV|73|7343|0
GKN||Gulkana|US|6216|-14545|1
GLA||Glasgow|GB|5587|-443|2|RAF Abbotsinch, RAF Ayr
GLD||Goodland|US|3937|-10170|0
GLF||Golfito|CR|865|-8318|1
GLH|Mid Delta|Greenville|US|3348|-9099|1
GLI||Glen Innes|AU|-2968|15169|0
GLK||Galcaio|SO|678|4745|0
GLO|Gloucestershire|Staverton|GB|5189|-217|0
GLS|Scholes International At Galveston|Galveston|US|2927|-9486|0
GLT||Gladstone|AU|-2387|15123|1
GLU||Gelephu|BT|2688|9046|0
GLV||Golovin|US|6455|-16301|0
GLZ|Gilze Rijen Air Base|Rijen|NL|5157|493|0
GMA||Gemena|CD|324|1977|1
GMB||Gambela|ET|813|3456|1
GME||Gomel|BY|5253|3102|1
GMI||Gasmata Island|PG|-627|15033|0
GMO|Gombe Lawanti|Gombe|NG|1030|1090|1
GMP|Seoul Gimpo|Seoul|KR|3756|12679|2|Kimpo
GMQ|Golog Maqên|Golog|CN|3442|10030|1
GMR||Totegegie|PF|-2308|-13489|1
GMU|Greenville Downtown|Greenville|US|3485|-8235|0
GMZ|La Gomera|Alajero|ES|2803|-1721|0
GNA||Hrodna|BY|5360|2405|0
GNB|Grenoble Alpes Isère|Grenoble|FR|4536|533|1
GND|Maurice Bishop|Saint George's|GD|1200|-6179|2|Point Salines
GNJ||Ganja|AZ|4074|4632|2|Kirovabad, Gyandzha Airport, Ganca
GNS|Binaka|Gunungsitoli|ID|117|9771|1
GNU||Goodnews|US|5912|-16158|0
GNV||Gainesville|US|2969|-8227|1
GNY|Şanlıurfa GAP|Şanlıurfa|TR|3745|3890|2
GOA|Genoa Cristoforo Colombo|Genoa|IT|4441|884|2|Genova Sestri
GOH||Nuuk|GL|6419|-5168|2|Nuussuaq, Mittarfik Nuuk, Nuuk International
GOI|Goa Dabolim|Goa|IN|1538|7383|2|Goa Airport, Dabolim Navy Airbase
GOJ|Nizhny Novgorod / Strigino|Nizhny Novgorod|RU|5623|4379|2
GOM||Goma|CD|-167|2924|2
GON|Groton New London|Groton|US|4133|-7205|0
GOP||Gorakhpur|IN|2674|8345|1
GOQ||Golmud|CN|3640|9479|1
GOT|Göteborg Landvetter|Göteborg|SE|5766|1228|2|Gothenburg
GOU||Garoua|CM|933|1337|2
GOV|Gove|Nhulunbuy|AU|-1227|13682|1
GOX|Manohar|Goa|IN|1574|7386|2|Mopa International
GOY|Tura Mountain|Tura|RU|6433|10043|0
GOZ||Gorna Oryahovitsa|BG|4315|2571|0
GPA|Patras Araxos Agamemnon|Patras|GR|3815|2143|1
GPI||Guapi|CO|257|-7790|1
GPL|Guapiles|Pococi|CR|1022|-8380|0
GPN|Garden Point|Pirlangimpi|AU|-1140|13043|0
GPO||General Pico|AR|-3570|-6376|0
GPS|Seymour Galapagos Ecological|Isla Baltra|EC|-45|-9027|1
GPT|Gulfport Biloxi|Gulfport|US|3041|-8907|1
GRB|Austin Straubel|Green Bay|US|4448|-8813|1
GRF|Gray Army Air Field|Joint Base Lewis McChord|US|4708|-12258|0
GRI|Central Nebraska|Grand Island|US|4097|-9831|1
GRJ||George|ZA|-3401|2238|2|P.W. Botha Airport
GRK||Killeen|US|3107|-9783|1
GRO|Girona-Costa Brava|Girona|ES|4190|276|2
GRQ||Groningen|NL|5312|658|2
GRR|Gerald R. Ford|Grand Rapids|US|4288|-8552|2
GRS|Grosseto Corrado Baccarini Air Base / Grosseto|Grosseto|IT|4276|1107|0
GRU|São Paulo/Guarulhos-Governor André Franco Montoro|São Paulo|BR|-2343|-4647|2|Cumbica
GRV|Akhmat Kadyrov Grozny|Grozny|RU|4339|4570|2|Grozny North, Grozny Severny
GRW|Graciosa|Santa Cruz da Graciosa|PT|3909|-2803|1
GRX|F.G.L.|Granada|ES|3719|-378|1
GRY|Grímsey|Grímsey/Sandvík|IS|6655|-1802|1
GRZ||Graz|AT|4699|1544|2|Thalerhof Airport, Fliegerhorst Nittner, Nittner Air Base
GSB|Seymour Johnson Air Force Base|Goldsboro|US|3534|-7796|0
GSE|Säve|Göteborg|SE|5777|1187|0
GSJ|San José|San Jose|GT|1394|-9084|0
GSM||Qeshm|IR|2675|5590|2|Qeshm Island
GSO|Piedmont Triad|Greensboro|US|3610|-7994|2
GSP|Greenville-Spartanburg|Greenville|US|3490|-8222|1
GST||Gustavus|US|5843|-13571|1
GSV|Gagarin|Saratov|RU|5171|4617|2
GTA|Gatokae Aerodrome|Gatokae|SB|-874|15820|0
GTE||Groote Eylandt|AU|-1397|13646|1
GTF||Great Falls|US|4748|-11137|1
GTN|Glentanner|Glentanner Station|NZ|-4391|17013|0
GTO|Jalaluddin|Gorontalo|ID|64|12285|0
GTR|Golden Triangle|Columbus/W Point/Starkville|US|3345|-8859|1
GUA|La Aurora|Guatemala City|GT|1458|-9053|2
GUB||Guerrero Negro|MX|2803|-11402|0
GUC|Gunnison Crested Butte|Gunnison|US|3853|-10693|1
GUH||Gunnedah|AU|-3096|15025|0
GUI||Guiria|VE|1057|-6231|0
GUJ|Edu Chaves Field|Guaratinguetá|BR|-2279|-4520|0
GUL||Goulburn|AU|-3481|14973|0
GUM|Antonio B. Won Pat|Hagåtña|GU|1348|14480|2|NAS Agana
GUP||Gallup|US|3551|-10879|1
GUQ||Guanare|VE|903|-6976|0
GUR||Gurney|PG|-1031|15033|1
GUS|Grissom Air Reserve Base|Peru|US|4065|-8615|0
GUW||Atyrau|KZ|4712|5182|2
GUY||Guymon|US|3669|-10151|0
GUZ||Guarapari|BR|-2065|-4049|0
GVA||Geneva|CH|4624|611|2|Cointrin Airport
GVN|Sovetskaya Gavan (Maygatka)|Sovetskaya Gavan|RU|4893|14004|0
GVR|Coronel Altino Machado|Governador Valadares|BR|-1890|-4198|1
GVX|Gävle-Sandviken|Gävle|SE|6059|1695|0
GWD|New Gwadar|Gwadar|PK|2530|6250|2|Feroz Khan Noon
GWE|Josiah Tungamirai Air Force Base|Gweru|ZW|-1944|2986|0
GWL||Gwalior|IN|2629|7823|1
GWO|Greenwood-Leflore|Greenwood|US|3350|-9009|0
GWT|Westerland Sylt|Sylt|DE|5491|834|1
GXF|Seiyun Hadhramaut|Seiyun|YE|1597|4879|2
GXG||Negage|AO|-775|1529|1
GXH|Gannan Xiahe|Gannan|CN|3482|10262|1
GXQ|Teniente Vidal|Coyhaique|CL|-4559|-7211|0
GYA||Guayaramerín|BO|-1089|-6538|1
GYD|Heydar Aliyev|Baku|AZ|4047|5005|2|Gaydar Aliyev
GYE|José Joaquín de Olmedo|Guayaquil|EC|-216|-7988|2
GYG||Magan|RU|6210|12955|0
GYI||Gisenyi|RW|-168|2926|0
GYM|General José María Yáñez|Guaymas|MX|2797|-11093|1
GYN|Santa Genoveva|Goiânia|BR|-1663|-4922|2
GYS|Guangyuan Panlong|Guangyuan|CN|3239|10569|1
GYU|Guyuan Liupanshan|Guyuan|CN|3608|10622|1
GYY|Gary/Chicago|Gary|US|4162|-8741|1
GYZ|Gruyere|Cosmo Newbery|AU|-2803|12382|0
GZG|Garze Gesar|Garzê|CN|3176|9955|0
GZM|Xewkija Heliport|Gozo|MT|3603|1427|0
GZO|Nusatupe|Gizo|SB|-810|15686|0
GZP|Gazipaşa-Alanya|Gazipaşa|TR|3630|3230|1
GZT|Gaziantep Oğuzeli|Gaziantep|TR|3695|3748|2
GZW||Qazvin|IR|3624|5005|0
HAA||Hasvik|NO|7049|2214|0
HAC||Hachijojima|JP|3311|13979|1
HAD||Halmstad|SE|5669|1282|1
HAH|Prince Said Ibrahim|Moroni|KM|-1153|4327|1
HAJ||Hannover|DE|5246|969|2
HAK|Haikou Meilan|Haikou|CN|1993|11046|2
HAL||Halali|NA|-1903|1646|0
HAM|Hamburg Helmut Schmidt|Hamburg|DE|5363|999|2
HAN|Noi Bai|Hanoi|VN|2122|10581|2|Noibai Airport
HAQ|Hanimaadhoo|Haa Dhaalu Atoll|MV|674|7317|2
HAS||Hail|SA|2744|4169|2|Hail Airport
HAU||Haugesund|NO|5935|521|1
HAV|José Martí|Havana|CU|2299|-8241|2|Habana
HAW||Haverfordwest|GB|5183|-496|0
HBA||Hobart|AU|-4284|14751|2
HBE||Alexandria|EG|3093|2970|2
HBG|Hattiesburg Bobby L Chain|Hattiesburg|US|3126|-8925|0
HBQ|Haibei Qilian|Haibei|CN|3801|10065|0
HBR||Hobart|US|3499|-9905|0
HBT|Hambantota Seaplane Base|Hambantota|LK|612|8110|0
HBX||Hubballi|IN|1536|7508|1
HCJ|Hechi Jinchengjiang|Hechi|CN|2480|10771|1
HCN||Hengchun|TW|2204|12073|0
HCQ||Halls Creek|AU|-1823|12767|0
HCR||Holy Cross|US|6219|-15977|1
HCZ|Chenzhou Beihu|Chenzhou|CN|2575|11285|1
HDD||Hyderabad|PK|2532|6837|0
HDF|Heringsdorf|Zirchow|DE|5388|1415|1
HDG||Handan|CN|3652|11442|1
HDK||Kulhudhuffushi|MV|663|7307|0
HDM||Hamadan|IR|3487|4856|1
HDN|Yampa Valley|Hayden|US|4048|-10722|1
HDO|Hindon|Ghaziabad|IN|2871|7736|0
HDS|Eastgate|Hoedspruit|ZA|-2436|3105|1
HDY||Hat Yai|TH|693|10039|2
HEA|Herat - Khwaja Abdullah Ansari|Herat|AF|3421|6223|2
HEH||Heho|MM|2075|9679|1
HEI|Heide-Büsum|Oesterdeichstrich|DE|5415|890|0
HEK|Heihe Aihui|Heihe|CN|5017|12731|1
HEL|Helsinki Vantaa|Helsinki|FI|6032|2496|2
HER|Heraklion International Nikos Kazantzakis|Heraklion|GR|3534|2518|2|Crete Island
HET|Hohhot Shengle|Hohhot|CN|4048|11157|2
HFA|Uri Michaeli Haifa|Haifa|IL|3281|3504|1
HFD|Hartford Brainard|Hartford|US|4174|-7265|0
HFE|Hefei Xinqiao|Hefei|CN|3199|11698|2
HFN|Hornafjörður|Höfn|IS|6430|-1523|1
HFS|Hagfors|Råda|SE|6002|1358|0
HFT||Hammerfest|NO|7068|2367|1
HGA|Egal|Hargeisa|SO|951|4408|2
HGD||Hughenden|AU|-2082|14423|0
HGH|Hangzhou Xiaoshan|Hangzhou|CN|3024|12043|2|Hang Zhou
HGI|Itanagar Donyi Polo Hollongi|Itanagar|IN|2697|9364|1
HGL|Helgoland-Düne|Helgoland|DE|5419|792|0
HGN||Mae Hong Son|TH|1930|9798|1
HGO||Korhogo|CI|939|-556|1
HGR|Hagerstown Regional Richard A Henson Field|Hagerstown|US|3971|-7773|1
HGU|Mount Hagen Kagamuga|Mount Hagen|PG|-583|14430|1
HHE|JMSDF Hachinohe Air Base / Hachinohe|Hachinohe|JP|4055|14147|0
HHH|Hilton Head|Hilton Head Island|US|3222|-8070|1
HHN|Frankfurt-Hahn|Frankfurt am Main|DE|4995|726|2
HHP|Shun Tak Heliport|Central and Western|HK|2229|11415|0
HHQ||Hua Hin|TH|1264|9995|1
HHR|Jack Northrop Field Hawthorne|Hawthorne|US|3392|-11833|1
HHZ||Hikueru|PF|-1755|-14261|0
HIA|Huai'an Lianshui|Huai'an|CN|3379|11913|2|Huaian
HIB|Range|Hibbing|US|4738|-9284|1
HID|Horn Island|Horn|AU|-1059|14229|1
HIF|Hill Air Force Base|Ogden|US|4112|-11197|0
HII||Lake Havasu City|US|3457|-11436|1
HIJ||Hiroshima|JP|3444|13292|2
HIL||Shilavo|ET|608|4476|0
HIM|Hingurakgoda Air Force Base|Polonnaruwa Town|LK|805|8098|0
HIN||Sacheon|KR|3509|12807|1
HIO|Portland Hillsboro|Portland|US|4554|-12295|0
HIR||Honiara|SB|-943|16005|2|Henderson Field
HIS|Hayman Island Resort Seaplane Base|Hayman Island|AU|-2006|14888|0
HJB|Hejing Bayinbuluke|Hejing|CN|4298|8400|0
HJJ|Huaihua Zhijiang|Huaihua|CN|2744|10970|1
HJR||Khajuraho|IN|2482|7992|1
HKD||Hakodate|JP|4177|14082|2
HKG||Hong Kong|HK|2231|11391|2|Chek Lap Kok Airport
HKK|Hokitika Airfield|Hokitika|NZ|-4271|17099|1
HKN|Hoskins|Kimbe|PG|-546|15041|1
HKT||Phuket|TH|811|9832|2
HKY||Hickory|US|3574|-8139|0
HLA|Lanseria|Johannesburg|ZA|-2594|2793|2
HLD|Hulunbuir Hailar|Hailar|CN|4921|11982|2|Hailar Dongshan
HLE|Saint Helena|Jamestown|SH|-1596|-565|1
HLG|Wheeling Ohio County|Wheeling|US|4017|-8065|0
HLH|Ulanhot Yilelite|Ulanhot|CN|4620|12201|0
HLN||Helena|US|4661|-11198|1
HLP|Halim Perdanakusuma|Jakarta|ID|-627|10689|2
HLT||Hamilton|AU|-3765|14207|0
HLZ||Hamilton|NZ|-3787|17533|1
HMA|Khanty Mansiysk|Khanty-Mansiysk|RU|6103|6909|1
HMB|Suhaj|Sohag|EG|2634|3174|2|Sohag Intl
HME|Hassi Messaoud-Oued Irara Krim Belkacem|Hassi Messaoud|DZ|3167|614|1
HMI||Hami|CN|4284|9367|1
HMJ||Khmelnytskyi|UA|4936|2693|0
HMN|Holloman Air Force Base|Alamogordo|US|3285|-10611|0
HMO|General Ignacio L. Pesqueira|Hermosillo|MX|2909|-11105|2
HMS|Haji Muhammad Sidik|Muara Teweh|ID|-103|11493|0
HMV||Hemavan|SE|6581|1508|0
HNA|Iwate Hanamaki|Hanamaki|JP|3943|14113|1
HND|Tokyo Haneda|Tokyo|JP|3555|13979|2
HNG|Hainanzhou Gonghe|Hainan|CN|3634|10048|0
HNH||Hoonah|US|5810|-13541|0
HNL|Daniel K. Inouye|Honolulu|US|2132|-15793|2|Hickam Air Force Base, Honolulu International
HNM||Hana|US|2080|-15601|1
HNS||Haines|US|5924|-13552|1
HNY|Hengyang Nanyue|Hengyang|CN|2672|11262|1
HOB|Lea County|Hobbs|US|3269|-10322|1
HOF|Al-Ahsa|Hofuf|SA|2529|4949|2
HOG|Frank Pais|Holguin|CU|2079|-7632|2
HOI|Hao|Otepa|PF|-1807|-14095|1
HOK|Hooker Creek|Lajamanu|AU|-1834|13064|0
HOM||Homer|US|5964|-15148|1
HON||Huron|US|4439|-9823|0
HOP|Campbell Army Airfield (Fort Campbell)|Fort Campbell|US|3667|-8749|0
HOQ|Hof-Plauen|Hof|DE|5029|1185|0
HOR||Horta|PT|3852|-2872|1
HOT|Memorial Field|Hot Springs|US|3448|-9310|1
HOU|William P. Hobby|Houston|US|2965|-9528|2
HOV|Ørsta-Volda|Ørsta|NO|6218|607|1
HPA|Lifuka Island|Lifuka|TO|-1978|-17434|1
HPB||Hooper Bay|US|6152|-16615|0
HPG|Shennongjia Hongping|Shennongjia|CN|3163|11034|1
HPH|Cat Bi|Haiphong|VN|2082|10672|2|Catbi Airport
HPN|Westchester County|White Plains|US|4107|-7371|1
HQL|Tashikuergan Hongqilafu|Tashikuergan|CN|3766|7529|1
HQM|Bowerman|Hoquiam|US|4697|-12394|0
HQQ|Anyang Hongqiqu|Anyang|CN|3587|11446|0
HRB|Harbin Taiping|Harbin|CN|4562|12625|2
HRE|Robert Gabriel Mugabe|Harare|ZW|-1793|3109|2
HRF||Hoarafushi|MV|697|7290|0
HRG||Hurghada|EG|2718|3380|2|Al Ghardaqah
HRI|Mattala Rajapaksa|Mattala|LK|628|8112|1
HRK||Kharkiv|UA|4993|3629|0
HRL|Valley|Harlingen|US|2623|-9765|1
HRM||Hassi R'Mel|DZ|3293|331|0
HRO|Boone County|Harrison|US|3626|-9315|1
HRS||Harrismith|ZA|-2823|2911|0
HSA|Hazrat Sultan|Turkıstan|KZ|4331|6855|2
HSC|Shaoguan Danxia|Shaoguan|CN|2498|11342|1
HSG|Kyushu Saga|Saga|JP|3315|13030|2
HSL||Huslia|US|6570|-15635|1
HSM||Horsham|AU|-3667|14217|0
HSN|Zhoushan Putuoshan|Zhoushan|CN|2993|12236|2
HSR||Rajkot|IN|2238|7104|2|Hirasar Airport
HSS|Maharaja Agrasen|Hisar|IN|2919|7574|2
HST|Homestead Air Reserve Base|Homestead|US|2549|-8038|0
HSV||Huntsville|US|3464|-8677|1
HSZ|Hsinchu Air Base|Hsinchu|TW|2482|12094|0
HTA|Chita-Kadala|Chita|RU|5203|11331|2
HTG||Khatanga|RU|7198|10249|1
HTI||Hamilton Island|AU|-2036|14895|1
HTN||Hotan|CN|3704|7986|1
HTS|Tri-State|Huntington|US|3837|-8256|1
HTT|Huatugou|Mengnai|CN|3820|9084|1
HTU||Hopetoun|AU|-3572|14236|0
HTV||Huntsville|US|3075|-9559|0
HTY|Hatay|Antakya|TR|3636|3629|1
HUA|Redstone Army Air Field|Redstone Arsnl Huntsville|US|3468|-8668|0
HUE|Humera|Akwi|ET|1383|3688|0
HUF||Terre Haute|US|3945|-8731|0
HUG||Huehuetenango|GT|1532|-9151|0
HUH|Huahine-Fare|Fare|PF|-1669|-15102|1
HUI|Phu Bai|Huế|VN|1640|10770|2|Phubai
HUL||Houlton|US|4612|-6779|0
HUN|Hualien Chiashan|Hualien|TW|2402|12162|2
HUO|Holingol Huolinhe|Holingol|CN|4549|11941|1
HUS||Hughes|US|6604|-15426|0
HUT||Hutchinson|US|3807|-9786|0
HUU|Alferez Fap David Figueroa Fernandini|Huánuco|PE|-988|-7620|1
HUX|Bahías de Huatulco|Huatulco|MX|1578|-9626|2
HUY|Humberside|Grimsby|GB|5358|-35|1
HUZ|Huizhou Pingtan|Huizhou|CN|2305|11460|1
HVA||Analalava|MG|-1463|4776|0
HVB||Hervey Bay|AU|-2532|15288|1
HVD||Khovd|MN|4795|9163|1
HVG||Honningsvåg|NO|7101|2598|1
HVN|Tweed New Haven|New Haven|US|4126|-7289|1
HVR|Havre City County|Havre|US|4854|-10976|1
HWN|Hwange National Park|Hwange|ZW|-1863|2702|0
HWO|North Perry|Hollywood|US|2600|-8024|0
HWR|Halwara|Ludhiana|IN|3075|7563|2|Halwara Air Force Station
HXD|Haixi Delingha|Delingha|CN|3713|9727|1
HXX||Hay|AU|-3453|14483|0
HYA|Cape Cod Gateway|Hyannis|US|4167|-7028|1
HYD|Rajiv Gandhi|Hyderabad|IN|1723|7843|2|Shamshabad
HYG|Hydaburg Seaplane Base|Hydaburg|US|5521|-13283|0
HYL|Hollis Clark Bay Seaplane Base|Hollis|US|5548|-13265|0
HYN|Taizhou Luqiao|Taizhou|CN|2856|12143|1
HYR|Sawyer County|Hayward|US|4603|-9144|0
HYS||Hays|US|3884|-9927|1
HZA|Heze Mudan|Heze|CN|3521|11574|1
HZB|Merville-Calonne|Merville|FR|5062|264|0
HZG|Hanzhong Chenggu|Hanzhong|CN|3313|10720|1
HZH||Liping|CN|2632|10915|1
HZK||Húsavík|IS|6595|-1743|0
HZU|Chengdu Huaizhou|Chengdu|CN|3068|10453|0
IAA||Igarka|RU|6744|8662|1
IAB|McConnell Air Force Base|Wichita|US|3762|-9727|0
IAD|Washington Dulles|Washington|US|3894|-7746|2
IAG||Niagara Falls|US|4311|-7895|1
IAH|George Bush Intercontinental|Houston|US|2998|-9534|2
IAM|Zarzaitine - In Aménas|In Aménas|DZ|2805|964|1
IAN|Bob Baker Memorial|Kiana|US|6698|-16044|1
IAO|Siargao|Del Carmen|PH|986|12601|0
IAR|Golden Ring Yaroslavl|Yaroslavl|RU|5756|4016|2
IAS||Iaşi|RO|4718|2762|2|Iasi, Jassy
IBA||Ibadan|NG|736|398|1
IBB|General Villamil|Puerto Villamil|EC|-94|-9095|0
IBE|Perales|Ibagué|CO|442|-7513|1
IBL|Indigo Bay Lodge|Bazaruto Island|MZ|-2171|3545|0
IBP||Iberia|PE|-1141|-6949|0
IBR|Ibaraki|Omitama|JP|3618|14041|2|Hyakuri
IBZ||Ibiza|ES|3887|137|2
ICC|Andrés Miguel Salazar Marcano|Isla de Coche|VE|1079|-6398|0
ICI||Cicia|FJ|-1774|-17934|0
ICN|Incheon|Seoul|KR|3747|12645|2
ICT|Wichita Dwight D. Eisenhower National|Wichita|US|3765|-9743|1
IDA||Idaho Falls|US|4351|-11207|1
IDR|Devi Ahilya Bai Holkar|Indore|IN|2272|7580|2
IEG|Zielona Góra-Babimost|Zielona Góra|PL|5214|1580|1
IEJ|Iejima|Ie|JP|2672|12779|0
IEV|Igor Sikorsky Kyiv|Kyiv|UA|5040|3045|0
IFJ||Ísafjörður|IS|6606|-2314|1
IFN|Isfahan Shahid Beheshti|Isfahan|IR|3276|5188|2|Esfahan
IFO||Ivano-Frankivsk|UA|4888|2469|0
IFP|Laughlin Bullhead|Bullhead City|US|3515|-11456|0
IGA|Inagua|Matthew Town|BS|2098|-7367|1
IGD||Iğdır|TR|3998|4388|1
IGG||Igiugig|US|5932|-15590|0
IGL|Çiğli Airbase|Çiğli|TR|3851|2701|0
IGM||Kingman|US|3526|-11394|0
IGR|Cataratas Del Iguazú|Puerto Iguazu|AR|-2574|-5447|1
IGS|Ingolstadt Manching|Ingolstadt|DE|4872|1153|0
IGT|Magas|Nazran|RU|4332|4501|1
IGU|Cataratas|Foz do Iguaçu|BR|-2559|-5449|2
IHR||Iranshahr|IR|2724|6072|0
IIA|Inishmaan Aerodrome|Inis Meáin|IE|5309|-957|0
IIL||Ilam|IR|3359|4640|0
IJK||Izhevsk|RU|5683|5346|1
IKA|Imam Khomeini|Tehran|IR|3542|5115|2|Ahmadabad
IKE|Ikerasak Heliport|Ikerasak|GL|7050|-5130|0
IKG||Karakol|KG|4251|7841|1
IKI||Iki|JP|3375|12979|1
IKK|Greater Kankakee|Kankakee|US|4107|-8785|0
IKO|Nikolski Air Station|Nikolski|US|5294|-16885|0
IKS||Tiksi|RU|7170|12890|1
IKT||Irkutsk|RU|5227|10440|2
IKU|Issyk-Kul|Tamchy|KG|4259|7670|2|Issyk-Kul Airport, Chok-Tal Airport
ILD|Lleida-Alguaire|Lleida|ES|4173|54|1
ILF||Ilford|CA|5605|-9562|0
ILG||Wilmington|US|3968|-7561|1
ILI||Iliamna|US|5975|-15491|1
ILM||Wilmington|US|3427|-7791|1
ILN|Wilmington Airpark|Wilmington|US|3943|-8379|0
ILO||Iloilo|PH|1083|12249|2|Iloilo City
ILP||Île des Pins|NC|-2259|16746|1
ILQ|General Jorge Fernandez Maldon|Ilo|PE|-1770|-7134|1
ILR|General Tunde Idiagbon|Ilorin|NG|844|449|2
ILS|Ilopango|San Salvador|SV|1370|-8912|1
ILY|Islay|Isle of Islay|GB|5568|-626|1
ILZ|Žilina-Dolný Hričov|Žilina|SK|4923|1861|0
IMF|Bir Tikendrajit|Imphal|IN|2476|9390|2
IMK||Simikot|NP|2997|8182|0
IMP|Prefeito Renato Moreira|Imperatriz|BR|-553|-4746|1
IMQ|Maku National|Showt|IR|3919|4493|0
IMT|Ford|Iron Mountain|US|4582|-8811|1
INA||Inta|RU|6606|6011|0
INB||Independence|BZ|1653|-8844|0
INC|Yinchuan Hedong|Yinchuan|CN|3832|10639|2
IND||Indianapolis|US|3972|-8629|2
INH||Inhambane|MZ|-2388|3541|1
INI|Niš Constantine the Great|Niš|RS|4334|2186|2
INK|Winkler County|Wink|US|3178|-10320|0
INL|Falls|International Falls|US|4857|-9340|1
INN||Innsbruck|AT|4726|1134|2|Kranebitten Airport
INO||Inongo|CD|-195|1829|0
INQ|Inisheer Aerodrome|Inis Oírr|IE|5306|-951|0
INT|Smith Reynolds|Winston Salem|US|3613|-8022|0
INU|Nauru|Yaren|NR|-55|16692|1
INV||Inverness|GB|5754|-405|1
INW|Winslow Lindbergh|Winslow|US|3502|-11072|0
INZ||In Salah|DZ|2725|251|1
IOA|Ioannina King Pyrrhus National|Ioannina|GR|3970|2082|1
IOM|Isle of Man|Douglas|IM|5408|-462|2|Ronaldsway
IOQ|Isortoq Heliport|Isortoq|GL|6555|-3898|0
IOR|Inishmore Aerodrome|Inis Mór|IE|5311|-965|0
IOS|Bahia - Jorge Amado|Ilhéus|BR|-1482|-3903|1
IOT|Illorsuit Heliport|Illorsuit|GL|7124|-5356|0
IPC|Mataveri|Easter Island|CL|-2717|-10942|2|Rapa Nui, Isla de Pascua Airport
IPH|Sultan Azlan Shah|Ipoh|MY|457|10109|2
IPI|San Luis|Ipiales|CO|86|-7767|1
IPL|Imperial County|Imperial|US|3284|-11557|1
IPN|Usiminas|Ipatinga|BR|-1947|-4249|1
IPT||Williamsport|US|4124|-7692|1
IQA|Al Asad Air Base|Hīt|IQ|3379|4244|0
IQM|Qiemo Yudu|Qiemo|CN|3823|8547|1
IQN|Qingyang Xifeng|Qingyang|CN|3580|10760|1
IQQ|Diego Aracena|Iquique|CL|-2054|-7018|2
IQT|Coronel FAP Francisco Secada Vignetta|Iquitos|PE|-378|-7331|2
IRA|Ngorangora|Kirakira|SB|-1045|16190|0
IRC|Circle City (New)|Circle|US|6583|-14408|0
IRD||Ishurdi|BD|2415|8905|0
IRG||Lockhart River|AU|-1279|14330|1
IRI||Iringa|TZ|-767|3575|0
IRJ|Capitan V A Almonacid|La Rioja|AR|-2938|-6680|1
IRK||Kirksville|US|4009|-9254|1
IRP|Matari|Isiro|CD|283|2759|1
IRZ|Tapuruquara|Santa Isabel do Rio Negro|BR|-38|-6499|0
ISA||Mount Isa|AU|-2067|13949|1
ISB||Islamabad|PK|3355|7283|2
ISC||St. Mary's|GB|4991|-629|0
ISE|Süleyman Demirel|Isparta|TR|3786|3037|1
ISG|New Ishigaki|Ishigaki|JP|2440|12424|1
ISK||Nashik|IN|2012|7391|2
ISL|İstanbul Atatürk|Istanbul|TR|4097|2882|0
ISM|Kissimmee Gateway|Orlando|US|2829|-8144|0
ISO|Kinston Regional Jetport At Stallings Field|Kinston|US|3533|-7761|0
ISP|Long Island MacArthur|Islip|US|4080|-7310|1
IST|İstanbul|Istanbul|TR|4127|2873|2
ISU|Jalal Talabani|Sulaymaniyah|IQ|3556|4532|1
ITA||Itacoatiara|BR|-313|-5848|0
ITB||Itaituba|BR|-424|-5600|1
ITH|Ithaca Tompkins|Ithaca|US|4249|-7646|1
ITM|Osaka Itami|Osaka|JP|3478|13544|2
ITO||Hilo|US|1972|-15505|1
ITU|Iturup|Kurilsk|RU|4526|14796|0
IUE|Niue|Alofi|NU|-1908|-16992|1
IUI|Innarsuit Heliport|Innarsuit|GL|7320|-5601|0
IVC||Invercargill|NZ|-4641|16831|1
IVD||Nusantara|ID|-116|11671|0
IVL||Ivalo|FI|6861|2741|2
IVR||Inverell|AU|-2989|15114|0
IWA|Ivanovo South|Ivanovo|RU|5694|4094|1
IWD|Gogebic Iron County|Ironwood|US|4653|-9013|0
IWJ|Iwami|Masuda|JP|3468|13179|1
IWK|Iwakuni Kintaikyo|Iwakuni|JP|3415|13225|1
IWO|Ioto (Iwo Jima) Airbase|Ogasawara|JP|2478|14132|0
IXA|Agartala - Maharaja Bir Bikram|Agartala|IN|2389|9124|1
IXB|Bagdogra|Siliguri|IN|2668|8833|2
IXC|Shaheed Bhagat Singh|Chandigarh|IN|3067|7679|2
IXD|Prayagraj|Allahabad|IN|2544|8173|1
IXE||Mangaluru|IN|1295|7489|2|Bajpe Airport
IXG||Belagavi|IN|1586|7462|1
IXH||Kailashahar|IN|2431|9201|0
IXI|Lilabari North Lakhimpur|Lilabari|IN|2730|9410|1
IXJ||Jammu|IN|3269|7484|1
IXK||Keshod|IN|2132|7027|1
IXL|Leh Kushok Bakula Rimpochee|Leh|IN|3414|7755|1
IXM||Madurai|IN|983|7809|1
IXP||Pathankot|IN|3223|7563|1
IXR|Birsa Munda|Ranchi|IN|2331|8532|1
IXS||Silchar|IN|2491|9298|1
IXU||Aurangabad|IN|1986|7540|1
IXV||Along|IN|2818|9480|0
IXW|Sonari|Jamshedpur|IN|2281|8617|0
IXX||Bidar|IN|1791|7749|0
IXY||Kandla|IN|2311|7010|1
IXZ|Veer Savarkar|Port Blair|IN|1164|9273|2|Port Blair Airport
IZA|Presidente Itamar Franco|Juiz de Fora|BR|-2151|-4317|1
IZO|Izumo Enmusubi|Izumo|JP|3541|13289|1
IZT|General Antonio Cárdenas Rodríguez National|Ixtepec|MX|1645|-9509|1
JAA||Jalalabad|AF|3440|7050|0
JAC|Jackson Hole|Jackson|US|4361|-11074|1
JAD|Perth Jandakot|Perth|AU|-3210|11588|0
JAE|Shumba|Jaén|PE|-559|-7877|1
JAF||Jaffna|LK|979|8007|2|SLAF Palaly, Kankesanturai
JAG|Shahbaz Air Base|Jacobabad|PK|2828|6845|0
JAI||Jaipur|IN|2682|7581|2
JAK||Jacmel|HT|1824|-7252|0
JAL|El Lencero|Emiliano Zapata|MX|1948|-9680|0
JAM|Bezmer Air Base|Bezmer|BG|4245|2635|0
JAN|Jackson-Medgar Wiley Evers|Jackson|US|3231|-9008|1
JAU|Francisco Carle|Jauja|PE|-1178|-7547|1
JAV||Ilulissat|GL|6925|-5105|2|Mittarfik Ilulissat, Ilulissat Lufthavn, Jakobshavn
JAX||Jacksonville|US|3049|-8169|2
JBB|Notohadinegoro|Jember|ID|-824|11369|0
JBK|Qitai Jiangbulake|Qitai|CN|4417|8955|0
JBQ||La Isabela|DO|1857|-6999|1
JBR||Jonesboro|US|3583|-9065|1
JCH|Qasigiannguit Heliport|Qasigiannguit|GL|6882|-5117|0
JCK||Julia Creek|AU|-2067|14172|0
JCL|České Budějovice South Bohemian|České Budějovice|CZ|4895|1443|2
JCR||Jacareacanga|BR|-623|-5778|0
JCT|Kimble County|Junction|US|3051|-9976|0
JCU|Ceuta Heliport|Ceuta|ES|3589|-531|0
JDE|Jiande Qiandaohu General|Hangzhou|CN|2936|11918|0
JDF|Francisco de Assis|Juiz de Fora|BR|-2179|-4339|1
JDG|Jeongseok|Jeju Island|KR|3340|12671|0
JDH||Jodhpur|IN|2625|7305|1
JDO|Orlando Bezerra de Menezes|Juazeiro do Norte|BR|-722|-3927|0
JDZ|Jingdezhen Luojia|Jingdezhen|CN|2934|11718|1
JED|King Abdulaziz|Jeddah|SA|2168|3916|2|Mecca, Hajj
JEE||Jérémie|HT|1866|-7417|1
JEG||Aasiaat|GL|6872|-5278|1
JEJ|Jeh|Ailinglapalap Atoll|MH|757|16896|0
JER|Jersey|St. Peter|JE|4921|-220|1
JFK|John F. Kennedy|New York|US|4064|-7378|2|Manhattan, New York City, Idlewild
JFN|Northeast Ohio|Ashtabula|US|4178|-8070|0
JFR||Paamiut|GL|6201|-4967|0
JGA||Jamnagar|IN|2247|7001|1
JGB||Jagdalpur|IN|1907|8204|0
JGD|Daxing'anling Elunchun|Jiagedaqi|CN|5037|12412|1
JGN||Jiayuguan|CN|3986|9834|2
JGO|Qeqertarsuaq Heliport|Qeqertarsuaq|GL|6925|-5351|0
JGR|Kangilinnguit Heliport|Kangilinnguit|GL|6123|-4810|0
JGS|Jinggangshan|Ji'an|CN|2686|11474|1
JHB|Senai|Johor Bahru|MY|164|10367|2
JHF|São Paulo Catarina Executive|São Paulo|BR|-2343|-4717|0
JHG|Xishuangbanna Gasa|Jinghong|CN|2197|10076|2|Sipsong Panna
JHM|Kapalua|Lahaina|US|2096|-15667|1
JHS||Sisimiut|GL|6695|-5373|1
JHW|Chautauqua County-Jamestown|Jamestown|US|4215|-7925|0
JIB|Djibouti-Ambouli|Djibouti|DJ|1155|4316|2|Camp Lemonnier
JIC|Jinchang Jinchuan|Jinchang|CN|3854|10235|1
JIJ|Gerad Wilwal|Jijiga|ET|933|4291|2|Garaad Wiil-Waal
JIK|Ikaria|Ikaria Island|GR|3768|2635|0
JIM||Jimma|ET|767|3682|1
JIO|Jos Orno Imsula|Tiakur|ID|-814|12791|0
JIQ|Qianjiang Wulingshan|Qianjiang|CN|2951|10883|1
JIU|Jiujiang Lushan|Jiujiang|CN|2948|11580|0
JJD|Comandante Ariston Pessoa|Cruz|BR|-291|-4036|1
JJG|Humberto Ghizzo Bortoluzzi|Jaguaruna|BR|-2868|-4906|0
JJI|Juanjui|Juanjuí|PE|-717|-7673|0
JJM|Mulika Lodge|Meru-Kinna|KE|17|3820|0
JJN|Quanzhou Jinjiang|Quanzhou|CN|2480|11859|2|Jinjiang Air Base, Chin Chiang, Qingyang
JJU||Qaqortoq|GL|6076|-4607|1
JKG||Jönköping|SE|5776|1407|1
JKH|Chios Island National|Chios Island|GR|3834|2614|1
JKL|Kalymnos|Kalymnos Island|GR|3696|2694|0
JKR||Janakpur|NP|2671|8592|1
JLG||Jalgaon|IN|2096|7563|0
JLN||Joplin|US|3715|-9450|1
JLR||Jabalpur|IN|2318|8005|1
JMJ|Lancang Jingmai|Pu'er|CN|2242|9978|1
JMK|Mykonos Island National|Mykonos|GR|3744|2535|1
JMO||Jomsom|NP|2878|8372|0
JMS||Jamestown|US|4693|-9868|1
JMU|Jiamusi Songjiang|Jiamusi|CN|4684|13046|1
JNB|O.R. Tambo|Johannesburg|ZA|-2614|2825|2
JNG|Jining Da'an|Jining|CN|3565|11674|1
JNH|Jiaxing Nanhu|Hangzhou|CN|3070|12066|1
JNN|Nanortalik Heliport|Nanortalik|GL|6014|-4523|0
JNS|Narsaq Heliport|Narsaq|GL|6092|-4606|0
JNU||Juneau|US|5835|-13457|1
JNX|Naxos Island National|Naxos|GR|3708|2537|0
JNZ|Jinzhou Bay|Jinzhou|CN|4094|12128|1
JOE||Joensuu|FI|6266|2962|1
JOG|Adisutjipto|Yogyakarta|ID|-779|11043|1
JOH||Port St Johns|ZA|-3161|2952|0
JOI|Lauro Carneiro de Loyola|Joinville|BR|-2622|-4880|1
JOK||Yoshkar-Ola|RU|5670|4790|0
JOL||Jolo|PH|605|12101|1
JOS|Yakubu Gowon|Jos|NG|964|887|1
JPA|Presidente Castro Pinto|João Pessoa|BR|-715|-3495|2
JPE|Nagib Demachki|Paragominas|BR|-302|-4732|0
JPR||Ji-Paraná|BR|-1087|-6185|0
JQA|Qaarsut|Uummannaq|GL|7073|-5270|0
JRA|West 30th Street Heliport|New York|US|4076|-7401|0
JRF|Kalaeloa|Kapolei|US|2131|-15807|0
JRG||Jharsuguda|IN|2191|8405|0
JRH||Jorhat|IN|2673|9418|1
JRO|Kilimanjaro|Arusha|TZ|-343|3707|2
JSA||Jaisalmer|IN|2689|7086|1
JSH||Sitia|GR|3522|2610|1
JSI|Skiathos Island National|Skiathos|GR|3918|2350|1
JSJ|Jiansanjiang Shidi|Jiansanjiang|CN|4711|13266|1
JSK|Jask|Bandar-e-Jask|IR|2565|5780|0
JSO|Dr. Luciano de Arruda Coelho|Sobral|BR|-361|-4023|0
JSR|Jessore|Jashore|BD|2318|8916|1
JST|John Murtha Johnstown Cambria County|Johnstown|US|4032|-7883|1
JSU||Maniitsoq|GL|6541|-5294|0
JSY|Syros|Syros Island|GR|3742|2495|0
JTC|Bauru/Arealva-Moussa Nakhal Tobias State|Bauru|BR|-2216|-4907|1
JTR||Santorini|GR|3640|2548|2
JTY|Astypalaia|Astypalaia Island|GR|3658|2638|0
JUB||Juba|SS|487|3160|2
JUH|Chizhou Jiuhuashan|Chizhou|CN|3074|11769|0
JUI||Juist|DE|5368|706|0
JUJ|Gobernador Horacio Guzman|San Salvador de Jujuy|AR|-2439|-6510|2
JUK|Ukkusissat Heliport|Ukkusissat|GL|7105|-5189|0
JUL|Inca Manco Capac|Juliaca|PE|-1547|-7016|2
JUM||Jumla|NP|2927|8219|0
JUU|Nuugaatsiaq Heliport|Nuugaatsiaq|GL|7154|-5321|0
JUV||Upernavik|GL|7279|-5613|0
JUZ||Quzhou|CN|2897|11890|1
JWA||Jwaneng|BW|-2460|2469|0
JWN||Zanjan|IR|3677|4836|0
JWO|Jungwon Air Base/Chungju|Gimseang-ro|KR|3703|12789|0
JXA|Jixi Xingkaihu|Jixi|CN|4529|13119|1
JXN|Jackson County|Jackson|US|4226|-8446|0
JYR||Jiroft|IR|2872|5768|0
JYV||Jyväskylä|FI|6240|2568|1
JZH|Jiuzhai Huanglong|Ngawa|CN|3285|10368|1
KAA||Kasama|ZM|-1021|3112|0
KAB||Kariba|ZW|-1652|2888|1
KAC||Qamishli|SY|3702|4119|1
KAD||Kaduna|NG|1070|732|2
KAE|Kake Seaplane Base|Kake|US|5697|-13395|0
KAG||Gangneung|KR|3775|12894|0
KAI|Kaieteur|Kaieteur Falls|GY|518|-5949|1
KAJ||Kajaani|FI|6429|2769|1
KAL||Kaltag|US|6432|-15874|0
KAN|Mallam Aminu Kano|Kano|NG|1205|852|2
KAO||Kuusamo|FI|6599|2924|1
KAT||Kaitaia|NZ|-3507|17329|1
KAU|Kauhava Airfield|Kauhava|FI|6313|2305|0
KAW||Kawthoung|MM|1005|9854|1
KAX||Kalbarri|AU|-2769|11426|0
KBC||Birch Creek|US|6627|-14582|0
KBK||Kushinagar|IN|2678|8389|0
KBL||Kabul|AF|3457|6921|2|Khwaja Rawash Airport
KBP||Boryspil|UA|5035|3089|0
KBR|Sultan Ismail Petra|Kota Baharu|MY|617|10229|1
KBS||Bo|SL|794|-1176|0
KBU|Gusti Syamsir Alam|Stagen|ID|-329|11616|0
KBV||Krabi|TH|810|9899|2
KCA|Kuqa Qiuci|Kuqa|CN|4168|8287|0
KCC|Coffman Cove Seaplane Base|Coffman Cove|US|5601|-13284|0
KCG||Chignik|US|5631|-15837|0
KCH||Kuching|MY|149|11035|2
KCM||Kahramanmaraş|TR|3754|3695|1
KCO|Cengiz Topel|Kartepe|TR|4074|3008|0
KCQ|Chignik Lake|Chignik|US|5626|-15877|0
KCT|Koggala|Galle|LK|599|8032|1
KCY|Krasnoyarsk Cheremshanka|Krasnoyarsk|RU|5618|9255|1
KCZ|Kochi Ryoma|Kōchi|JP|3355|13367|2|Nankoku
KDD||Khuzdar|PK|2779|6665|0
KDH|Ahmad Shah Baba|Kandahar|AF|3151|6585|2|Kandahar Airfield
KDI|Haluoleo|Kendari|ID|-408|12242|0
KDL||Kärdla|EE|5899|2283|1
KDM|Kaadedhdhoo|Huvadhu Atoll|MV|49|7300|1
KDO||Kadhdhoo|MV|186|7352|1
KDT|Kamphaeng Saen|Nakhon Pathom|TH|1410|9992|0
KDU||Skardu|PK|3534|7554|2
KDV||Vunisea|FJ|-1906|17816|0
KDZ|Polgolla Reservoir Seaplane Base|Kandy|LK|733|8064|0
KEB||Nanwalek|US|5935|-15193|0
KEF|Keflavik|Reykjavík|IS|6399|-2261|2
KEH|Kenmore Air Harbor LLC Seaplane Base|Kenmore|US|4775|-12226|0
KEJ|Alexei Leonov Kemerovo|Kemerovo|RU|5527|8611|2
KEL|Kiel-Holtenau|Kiel|DE|5438|1015|0
KEM|Kemi-Tornio|Kemi|FI|6578|2458|1
KEN||Kenema|SL|790|-1117|0
KEP||Nepalgunj|NP|2810|8167|1
KER|Ayatollah Hashemi Rafsanjani|Kerman|IR|3027|5695|2
KES||Kelsey|CA|5604|-9651|0
KET||Kengtung|MM|2130|9964|1
KEV|Halli|Jämsä|FI|6186|2479|0
KEW||Keewaywin|CA|5299|-9284|0
KFG||Kalkgurung|AU|-1743|13081|0
KFP||False Pass|US|5485|-16341|0
KFS||Kastamonu|TR|4131|3380|1
KFZ||Kukës|AL|4204|2042|0
KGA||Kananga|CD|-590|2247|1
KGC||Kingscote|AU|-3571|13752|1
KGD|Khrabrovo|Kaliningrad|RU|5489|2060|2
KGE|Kaghau|Kagau Island|SB|-733|15758|0
KGF|Sary-Arka|Karaganda|KZ|4967|7333|2
KGG||Kédougou|SN|1257|-1222|0
KGI|Kalgoorlie Boulder|Kalgoorlie|AU|-3079|12146|1
KGJ||Karonga|MW|-995|3389|0
KGK||Koliganek|US|5973|-15726|0
KGL||Kigali|RW|-197|3014|2
KGP||Kogalym|RU|6219|7453|1
KGQ|Kangersuatsiaq Heliport|Kangersuatsiaq|GL|7238|-5554|0
KGS||Kos|GR|3679|2709|2
KGT|Kangding|Garzê|CN|3014|10174|1
KGX||Grayling|US|6290|-16007|0
KGY||Kingaroy|AU|-2658|15184|0
KHD||Khoram Abad|IR|3344|4828|1
KHE||Kherson|UA|4668|3251|0
KHG|Kashgar Laining|Kashgar|CN|3954|7602|2|Kashi Airport
KHH||Kaohsiung|TW|2258|12035|2
KHI|Jinnah|Karachi|PK|2491|6716|2|Drigh Road Airstrip
KHJ|Kauhajoki Airfield|Kauhajoki|FI|6246|2239|0
KHK||Khark|IR|2926|5032|1
KHM||Kanti|MM|2599|9567|0
KHN|Nanchang Changbei|Nanchang|CN|2886|11590|2
KHS||Khasab|OM|2617|5624|1
KHT||Khost|AF|3328|6981|1
KHV|Khabarovsk Novy|Khabarovsk|RU|4853|13519|1
KHX|Savannah Airstrip|Kihihi|UG|-72|2970|1
KHZ||Kauehi|PF|-1578|-14513|0
KID||Kristianstad|SE|5592|1409|0
KIE|Aropa|Kieta|PG|-631|15573|0
KIF||Kingfisher Lake|CA|5301|-8986|0
KIH|Kish|Kish Island|IR|2653|5398|2
KIJ||Niigata|JP|3795|13911|2
KIK||Kirkuk|IQ|3547|4435|2|Kirkuk Air Base
KIM||Kimberley|ZA|-2881|2476|2
KIN|Norman Manley|Kingston|JM|1794|-7679|2
KIO|Kili|Kili Island|MH|564|16912|0
KIR|Kerry|Farranfore|IE|5218|-952|1
KIS||Kisumu|KE|-9|3473|2
KIT|Kithira|Kithira Island|GR|3627|2302|0
KIW|Southdowns|Kitwe|ZM|-1290|2815|0
KIX|Kansai|Osaka|JP|3443|13524|2
KJA||Krasnoyarsk|RU|5618|9249|2|Yemelyanovo
KJB||Kurnool|IN|1572|7817|1
KJH|Kaili Huangping|Kaili|CN|2697|10799|1
KJI|Burqin Kanas|Burqin|CN|4822|8700|1
KJK|Kortrijk-Wevelgem|Wevelgem|BE|5082|321|0
KJT||Kertajati|ID|-665|10817|1
KKA|Koyuk Alfred Adams|Koyuk|US|6494|-16115|0
KKB|Kitoi Bay Seaplane Base|Kitoi Bay|US|5819|-15237|0
KKC||Khon Kaen|TH|1647|10278|1
KKE||Kerikeri|NZ|-3526|17391|1
KKH||Kongiganak|US|5996|-16288|0
KKI||Akiachak|US|6091|-16149|0
KKJ||Kitakyushu|JP|3385|13104|2|kokuraminami
KKM|Khok Kathiam|Lop Buri|TH|1487|10066|0
KKN||Kirkenes|NO|6973|2989|1
KKR|Kaukura|Raitahiti|PF|-1566|-14688|1
KKS||Kashan|IR|3390|5158|1
KKW||Kikwit|CD|-504|1879|1
KKX||Kikai|JP|2832|12993|1
KLC||Kaolack|SN|1415|-1605|0
KLD|Migalovo Air Base|Tver|RU|5682|3576|0
KLF|Grabtsevo|Kaluga|RU|5455|3637|0
KLG||Kalskag|US|6154|-16034|0
KLH||Kolhapur|IN|1666|7429|1
KLN||Larsen Bay|US|5754|-15398|0
KLO||Kalibo|PH|1168|12238|2
KLP|Seruyan Kuala Pembuang|Seruyan|ID|-338|11254|0
KLR||Kalmar|SE|5669|1629|1
KLS|Southwest Washington|Kelso|US|4612|-12290|0
KLU||Klagenfurt|AT|4664|1434|2
KLV||Karlovy Vary|CZ|5020|1292|1
KLW||Klawock|US|5558|-13308|1
KLX||Kalamata|GR|3707|2203|1
KLZ||Kleinsee|ZA|-2969|1709|0
KMA||Kerema|PG|-796|14577|1
KMC||King Khaled Military City|SA|2790|4553|1
KME||Kamembe|RW|-246|2891|1
KMG|Kunming Changshui|Kunming|CN|2511|10294|2
KMH|Johan Pienaar|Kuruman|ZA|-2746|2341|0
KMI||Miyazaki|JP|3188|13145|2
KMJ||Kumamoto|JP|3284|13085|2
KMN|Kamina City|Kamina|CD|-873|2499|0
KMO||Manokotak|US|5893|-15890|0
KMP||Keetmanshoop|NA|-2654|1811|0
KMQ|Komatsu|Kanazawa|JP|3639|13641|2
KMS|Prempeh I|Kumasi|GH|671|-159|2
KMU||Kismayo|SO|-38|4246|0
KMW|Kostroma Sokerkino|Kostroma|RU|5780|4102|1
KMX|King Khalid Air Base|Khamis Mushait|SA|1830|4280|0
KMY|Moser Bay Seaplane Base|Moser Bay|US|5703|-15415|0
KNA||Viña del Mar|CL|-3295|-7148|0
KND||Kindu|CD|-292|2592|1
KNF|RAF Marham|King's Lynn|GB|5265|55|0
KNG|Utarom|Kaimana|ID|-364|13370|1
KNH|Kinmen|Shang-I|TW|2443|11836|1
KNK||Kokhanok|US|5943|-15480|0
KNO|Kualanamu|Medan|ID|364|9887|2
KNQ||Koné|NC|-2105|16484|1
KNR||Jam|IR|2782|5235|0
KNS||King Island|AU|-3988|14388|1
KNU||Kanpur|IN|2640|8041|1
KNW||New Stuyahok|US|5945|-15737|0
KNX|East Kimberley Regional (Kununurra)|Kununurra|AU|-1578|12871|1
KOA|Ellison Onizuka Kona|Kailua-Kona|US|1974|-15605|2
KOC||Koumac|NC|-2055|16426|0
KOE|El Tari|Kupang|ID|-1017|12367|1
KOI||Kirkwall|GB|5896|-291|1
KOJ||Kagoshima|JP|3180|13072|2
KOK|Kokkola-Pietarsaari|Kokkola|FI|6372|2314|1
KOP||Nakhon Phanom|TH|1738|10464|1
KOS|Sihanouk|Preah Sihanouk|KH|1057|10363|2|Kompong Som, Kang Keng Airport
KOT||Kotlik|US|6303|-16353|0
KOU|Koulamoutou Mabimbi|Koulamoutou|GA|-118|1244|0
KOV||Kokshetau|KZ|5333|6959|2
KOW|Ganzhou Huangjin|Ganzhou|CN|2585|11478|0
KOY|Olga Bay Seaplane Base|Olga Bay|US|5716|-15423|0
KOZ||Ouzinkie|US|5794|-15246|0
KPB|Point Baker Seaplane Base|Point Baker|US|5635|-13362|0
KPC|Port Clarence Coast Guard Station|Port Clarence|US|6525|-16686|0
KPN||Kipnuk|US|5993|-16403|0
KPO||Pohang|KR|3599|12942|1
KPR|Port Williams Seaplane Base|Port Williams|US|5849|-15258|0
KPS||Kempsey|AU|-3107|15277|0
KPV||Perryville|US|5591|-15916|0
KPW||Keperveem|RU|6785|16614|1
KPY|Port Bailey Seaplane Base|Port Bailey|US|5793|-15304|0
KQA||Akutan|US|5414|-16560|0
KQH|Kishangarh|Ajmer|IN|2659|7481|1
KQR||Karara|AU|-2922|11669|0
KQT||Bokhtar|TJ|3787|6886|2|Kurgan-Tube, Qurghonteppa
KRA||Kerang|AU|-3575|14394|0
KRB||Karumba|AU|-1746|14083|0
KRC|Departi Parbo|Sungai Penuh|ID|-209|10147|0
KRE||Kirundo|BI|-254|3009|0
KRF|Kramfors-Sollefteå Höga Kusten|Nyland|SE|6305|1777|1
KRI||Kikori|PG|-742|14425|0
KRK|Kraków John Paul II|Kraków|PL|5008|1978|2|Krakov
KRL|Korla Licheng|Korla|CN|4161|8614|1
KRN||Kiruna|SE|6782|2034|2
KRO||Kurgan|RU|5548|6542|1
KRP|Midtjyllands|Karup|DK|5630|910|1
KRR|Krasnodar Pashkovsky|Krasnodar|RU|4503|3917|2|Pashkovskiy Airport, Pashkovsky Airport
KRS||Kristiansand|NO|5820|809|2|Kjevik Airport
KRT||Khartoum|SD|1559|3255|2
KRW||Turkmenbaşy|TM|4006|5301|1
KRY||Karamay|CN|4547|8495|0
KSA|Kosrae|Okat|FM|536|16296|2|Caroline Islands Airport
KSC||Košice|SK|4866|2124|1
KSD||Karlstad|SE|5944|1334|1
KSF||Kassel|DE|5142|939|2|Kassel-Calden
KSH|Shahid Ashrafi Esfahani|Kermanshah|IR|3435|4716|1
KSJ|Kasos|Kasos Island|GR|3542|2691|0
KSK||Karlskoga|SE|5935|1450|0
KSL||Kassala|SD|1539|3633|1
KSM||St Mary's|US|6206|-16330|0
KSN||Kostanay|KZ|5321|6355|2
KSO|Kastoria National|Argos Orestiko|GR|4045|2128|0
KSQ||Karshi|UZ|3880|6577|1
KSR|Selayar - Haji Aroeppala|Benteng|ID|-618|12044|0
KSU|Kristiansund|Kvernberget|NO|6311|782|1
KSY||Kars|TR|4056|4312|1
KSZ||Kotlas|RU|6124|4670|1
KTA||Karratha|AU|-2071|11677|1
KTB|Thorne Bay Seaplane Base|Thorne Bay|US|5568|-13253|0
KTD|Kitadaito|Kitadaitōjima|JP|2594|13133|1
KTE||Kerteh|MY|454|10343|0
KTG|Rahadi Osman|Ketapang|ID|-182|10996|1
KTI|Techo|Phnom Penh|KH|1136|10492|2
KTL||Kitale|KE|97|3496|0
KTM|Tribhuvan|Kathmandu|NP|2770|8536|2|gaucharan, Bagmati
KTN||Ketchikan|US|5536|-13171|1
KTP||Tinson Pen|JM|1799|-7682|1
KTQ||Kitee|FI|6217|3007|0
KTR||Tindal|AU|-1452|13238|0
KTS||Brevig Mission|US|6533|-16647|0
KTT||Kittilä|FI|6770|2485|2
KTU||Kota|IN|2516|7585|0
KTW|Katowice Wojciech Korfanty|Katowice|PL|5048|1908|2|Pyrzowice, Silesia, Silesia Metropolis, Gliwice, Bytom
KUA||Kuantan|MY|378|10321|1
KUD||Kudat|MY|692|11684|0
KUF|Kurumoch|Samara|RU|5350|5016|2
KUG||Kubin Island|AU|-1023|14222|0
KUH||Kushiro|JP|4304|14419|1
KUK||Kasigluk|US|6087|-16252|0
KUL||Kuala Lumpur|MY|275|10171|2
KUM||Yakushima|JP|3039|13066|1
KUN||Kaunas|LT|5496|2409|2
KUO||Kuopio|FI|6301|2780|2
KUS||Kulusuk|GL|6557|-3712|1
KUT|David the Builder Kutaisi|Kutaisi|GE|4218|4249|2|Kopitnari
KUU|Kullu Manali|Bhuntar|IN|3188|7715|1
KUV||Gunsan|KR|3590|12662|1
KUZ|Kuummiut Heliport|Kuummiut|GL|6586|-3700|0
KVA|Kavala Alexander the Great|Kavala|GR|4091|2462|2|Megas Alexandros
KVB||Skövde|SE|5846|1397|0
KVC||King Cove|US|5512|-16227|0
KVG||Kavieng|PG|-258|15081|1
KVK|Kirovsk-Apatity|Apatity|RU|6746|3359|0
KVL||Kivalina|US|6773|-16456|0
KVM||Markovo|RU|6467|17042|0
KVO|Morava|Kraljevo|RS|4382|2059|1
KVX|Pobedilovo|Kirov|RU|5850|4935|1
KWA|Bucholz Army Air Field|Kwajalein|MH|872|16773|1
KWB|Dewadaru|Karimunjawa|ID|-580|11048|0
KWE|Guiyang Longdongbao|Guiyang|CN|2654|10680|2|Kaiyang Guiyang Air Base, Guiyang Air Base
KWG||Kryvyi Rih|UA|4804|3321|0
KWI|Kuwait|Kuwait City|KW|2922|4797|2|Al Mubarak Air Base
KWJ||Gwangju|KR|3512|12681|1
KWK||Kwigillingok|US|5988|-16317|0
KWL|Guilin Liangjiang|Guilin|CN|2522|11004|2
KWM||Kowanyama|AU|-1549|14175|1
KWN||Quinhagak|US|5976|-16184|0
KWP|West Point Village Seaplane Base|West Point|US|5777|-15355|0
KWT||Kwethluk|US|6079|-16144|0
KWY||Kiwayu|KE|-196|4130|0
KWZ||Kolwezi|CD|-1077|2551|1
KXA|Kasaan Seaplane Base|Kasaan|US|5554|-13240|0
KXB|Sangia Nibandera|Kolaka|ID|-434|12152|1
KXE|P C Pelser|Klerksdorp|ZA|-2687|2672|0
KXF||Koro Island|FJ|-1735|17942|0
KXK||Komsomolsk-on-Amur|RU|5041|13693|1
KXO||Kisoro|UG|-128|2972|0
KYA||Konya|TR|3798|3256|2
KYD|Lanyu|Orchid Island|TW|2203|12154|1
KYE|Rene Mouawad Air Base|Tripoli|LB|3459|3601|0
KYK||Karluk|US|5757|-15445|0
KYP||Kyaukpyu|MM|1943|9353|1
KYS|Kayes Dag Dag|Kayes|ML|1448|-1140|1
KYU||Koyukuk|US|6488|-15773|0
KYZ||Kyzyl|RU|5167|9440|1
KZB|Zachar Bay Seaplane Base|Zachar Bay|US|5755|-15375|0
KZI|Kozani National|Kozani|GR|4029|2184|1
KZN||Kazan|RU|5561|4928|2
KZO|Korkyt Ata|Kyzylorda|KZ|4471|6559|2|Kyzylorda Southwest
KZR|Zafer|Altıntaş|TR|3911|3013|1
KZS|Kastelorizo|Kastelorizo Island|GR|3614|2958|0
LAA|Southeast Colorado|Lamar|US|3807|-10269|0
LAD|Quatro de Fevereiro|Luanda|AO|-886|1323|0
LAE|Nadzab Tomodachi|Lae|PG|-657|14673|2
LAF|Purdue University|West Lafayette|US|4041|-8694|1
LAI||Lannion|FR|4875|-347|0
LAJ||Lages|BR|-2778|-5028|1
LAK|Aklavik/Freddie Carmichael|Aklavik|CA|6822|-13501|0
LAL|Lakeland Linder|Lakeland|US|2799|-8202|1
LAN|Capital Region|Lansing|US|4278|-8459|1
LAO||Laoag|PH|1818|12053|2|Gabu Airfield, Laoag Airfield
LAP|Manuel Márquez de León|La Paz|MX|2407|-11036|1
LAQ|Al Abraq|Al Bayda|LY|3279|2195|2|Beida
LAR||Laramie|US|4131|-10568|1
LAS|Harry Reid|Las Vegas|US|3608|-11515|2
LAU|Manda|Lamu|KE|-225|4091|1
LAW|Lawton Fort Sill|Lawton|US|3457|-9842|1
LAX||Los Angeles|US|3394|-11841|2|Tom Bradley
LAY||Ladysmith|ZA|-2858|2975|0
LAZ||Bom Jesus da Lapa|BR|-1326|-4341|0
LBA|Leeds Bradford|Leeds|GB|5387|-166|2
LBB|Lubbock Preston Smith|Lubbock|US|3366|-10182|1
LBC|Lübeck Blankensee|Lübeck|DE|5381|1072|1
LBD||Khujand|TJ|4022|6969|2|Khodjend, Khodzhent, Leninabad, Khudzhand
LBE|Arnold Palmer|Latrobe|US|4028|-7940|1
LBF||North Platte|US|4113|-10068|1
LBG|Paris-Le Bourget|Paris|FR|4896|244|0
LBH|Palm Beach Seaplane Base|Sydney|AU|-3359|15132|0
LBI|Albi Le Sequestre airport|Albi|FR|4391|211|0
LBJ|Komodo|Labuan Bajo|ID|-848|11989|0
LBL|Liberal Mid-America|Liberal|US|3704|-10096|1
LBP||Long Banga|MY|320|11540|0
LBQ||Lambarene|GA|-70|1025|0
LBR||Lábrea|BR|-728|-6477|0
LBS||Labasa|FJ|-1647|17934|1
LBT||Lumberton|US|3461|-7906|0
LBU||Labuan|MY|530|11525|1
LBV|Libreville Leon M'ba|Libreville|GA|46|941|2
LBW|Yuvai Semaring|Long Bawan|ID|390|11569|0
LBX||Lubang|PH|1386|12011|0
LBY||La Baule-Escoublac|FR|4729|-235|0
LCA||Larnaca|CY|3488|3362|2
LCC|Lecce Galatina Air Base / Galatina Fortunato Cesari|Lecce|IT|4024|1813|0
LCE|Golosón|La Ceiba|HN|1574|-8685|1
LCG|A Coruña|La Coruña|ES|4330|-838|1
LCH||Lake Charles|US|3013|-9322|1
LCJ|Łódź Władysław Reymont|Łódź|PL|5172|1940|2|Lublinek
LCK|Rickenbacker|Columbus|US|3981|-8293|1
LCR|Virgilio Barco Vargas (La Chorrera)|La Chorrera|CO|-146|-7280|0
LCX|Liancheng Guanzhishan|Longyan|CN|2568|11675|1
LCY|London City|London|GB|5151|6|1
LDB|Governor José Richa|Londrina|BR|-2333|-5113|1
LDE|Tarbes-Lourdes-Pyrénées|Tarbes|FR|4318|-1|1
LDG||Leshukonskoye|RU|6490|4572|0
LDH||Lord Howe Island|AU|-3154|15908|0
LDS|Yichun Lindu|Yichun|CN|4775|12902|1
LDU||Lahad Datu|MY|503|11832|1
LDV|Landivisiau Air Base|Landivisiau|FR|4853|-415|0
LDX||Saint-Laurent-du-Maroni|GF|548|-5403|1
LDY|City of Derry|Londonderry/Derry|GB|5504|-716|1
LEA|Learmonth|Exmouth|AU|-2224|11409|1
LEB||Lebanon|US|4363|-7230|1
LEC|Coronel Horácio de Mattos|Lençóis|BR|-1248|-4128|0
LED|Pulkovo|St. Petersburg|RU|5980|3026|2|Leningrad, Shosseynaya Airport, Saint Petersburg, Petrograd
LEE||Leesburg|US|2882|-8181|0
LEH|Le Havre-Octeville|Le Havre|FR|4953|9|0
LEI||Almería|ES|3684|-237|1
LEJ|Leipzig/Halle|Leipzig|DE|5142|1223|2|Schkeuditz Airport
LEL||Lake Evella|AU|-1250|13581|0
LEN||León|ES|4259|-565|1
LEQ||Land's End|GB|5010|-567|0
LER||Leinster|AU|-2784|12070|1
LET|Alfredo Vásquez Cobo|Leticia|CO|-419|-6994|1
LEU|Pirineus - la Seu d'Urgel|La Seu d'Urgell Pyrenees and Andorra|ES|4234|141|1
LEV|Levuka Airfield|Bureta|FJ|-1771|17876|0
LEX|Blue Grass|Lexington|US|3804|-8461|1
LEY||Lelystad|NL|5245|551|0
LFI|Langley Air Force Base|Hampton|US|3708|-7636|0
LFK|Angelina County|Lufkin|US|3123|-9475|0
LFM||Lamerd|IR|2737|5319|1
LFQ|Linfen Yaodu|Linfen|CN|3613|11164|1
LFR||La Fria|VE|824|-7227|0
LFT||Lafayette|US|3021|-9199|1
LFW|Lomé-Tokoin|Lomé|TG|617|125|2
LGA|LaGuardia|New York|US|4078|-7387|2|Manhattan, New York City, Glenn H. Curtiss Airport
LGB||Long Beach|US|3382|-11815|2|Daugherty Field
LGG||Liège|BE|5064|544|1
LGH||Leigh Creek|AU|-3060|13843|0
LGI||Deadman's Cay|BS|2318|-7509|1
LGK||Langkawi|MY|633|9973|2
LGL|Long Lellang|Long Datih|MY|342|11515|0
LGR||Cochrane|CL|-4724|-7259|0
LGS|Comodoro D.R. Salomón|Malargue|AR|-3549|-6957|0
LGU|Logan-Cache|Logan|US|4179|-11185|0
LGW|London Gatwick|London|GB|5115|-19|2|Crawley, Charlwood
LGZ|Shannan Longzi|Shannan|CN|2842|9235|0
LHA|Lahr|Lahr/Schwarzwald|DE|4837|783|0
LHE|Allama Iqbal|Lahore|PK|3152|7440|2
LHG||Lightning Ridge|AU|-2945|14798|1
LHK|Guangzhou MR Air Base / Guanghua|Xiangyang|CN|3239|11169|0
LHL||Lachin|AZ|3988|4636|1
LHN||Linhares|BR|-1936|-4007|0
LHR|London Heathrow|London|GB|5147|-46|2|Londres
LHS||Las Heras|AR|-4654|-6897|1
LHW|Lanzhou Zhongchuan|Lanzhou|CN|3652|10362|2|Datong Air Base
LIF||Lifou|NC|-2077|16724|1
LIG||Limoges|FR|4586|118|1
LIH||Lihue|US|2197|-15934|2
LIK|Likiep|Likiep Island|MH|982|16931|0
LIL||Lille|FR|5057|310|2
LIM|Jorge Chávez|Lima|PE|-1202|-7711|2
LIN|Milano Linate|Milan|IT|4545|928|2|E Forlanini
LIO||Limón|CR|996|-8302|1
LIP||Lins|BR|-2166|-4973|0
LIQ||Lisala|CD|217|2150|0
LIR|Daniel Oduber Quirós|Liberia|CR|1059|-8554|2|Guanacaste, Liberia International
LIS|Lisbon Humberto Delgado|Lisbon|PT|3878|-914|2|Lisboa, Portela
LIT|Bill & Hillary Clinton National|Little Rock|US|3473|-9222|1
LIW||Loikaw|MM|1969|9721|1
LJG|Lijiang Sanyi|Lijiang|CN|2668|10024|2|Yunlong Air Base
LJN|Texas Gulf Coast|Angleton|US|2911|-9546|0
LJU|Ljubljana Jože Pučnik|Ljubljana|SI|4622|1446|2|Kranj
LKA|Larantuka Gewayentana|Tiwatobi|ID|-827|12300|0
LKB||Lakeba Island|FJ|-1820|-17882|0
LKE|Kenmore Air Harbor Seaplane Base|Seattle|US|4763|-12234|0
LKG||Lokichogio|KE|420|3435|0
LKI|Lasikin|Lubang|ID|241|9633|0
LKL||Lakselv|NO|7007|2497|1
LKM|Bolaang Mongondow|Lolak|ID|89|12403|0
LKN||Leknes|NO|6815|1361|1
LKO|Chaudhary Charan Singh|Lucknow|IN|2676|8089|2
LKY|Lake Manyara|Lake Manyara National Park|TZ|-338|3582|0
LKZ|RAF Lakenheath|Brandon|GB|5241|56|0
LLA||Luleå|SE|6554|2212|2|Kallax Air Base
LLB|Libo|Qiannan|CN|2545|10796|0
LLC|Cagayan North|Lal-lo|PH|1818|12175|0
LLF|Yongzhou Lingling|Yongzhou|CN|2634|11161|1
LLK||Lankaran|AZ|3876|4881|0
LLO|Bua - Palopo Lagaligo|Palopo|ID|-308|12024|0
LLU|Alluitsup Paa Heliport|Alluitsup Paa|GL|6046|-4557|0
LLV|Lüliang Dawu|Lüliang|CN|3768|11114|1
LLW|Kamuzu|Lilongwe|MW|-1379|3378|2|Lilongwe International
LMA||Minchumina|US|6389|-15230|0
LMC||La Macarena|CO|218|-7379|0
LME|Le Mans-Arnage|Le Mans|FR|4795|20|0
LMM|Valle del Fuerte|Los Mochis|MX|2569|-10908|1
LMN||Limbang|MY|481|11501|1
LMO|RAF Lossiemouth|Lossiemouth|GB|5771|-334|0
LMP||Lampedusa|IT|3550|1262|1
LMQ||Marsa al Brega|LY|3038|1958|0
LMR|Lime Acres Finsch Mine|Lime Acres|ZA|-2836|2344|0
LMT|Crater Lake-Klamath|Klamath Falls|US|4216|-12173|0
LMY||Lake Murray|PG|-701|14149|0
LNB||Lamen Bay|VU|-1658|16816|0
LND|Hunt Field|Lander|US|4282|-10873|0
LNE||Lonorore|VU|-1587|16817|0
LNJ|Lincang Boshang|Lincang|CN|2374|10003|1
LNK||Lincoln|US|4084|-9676|1
LNL|Longnan Chengzhou|Longnan|CN|3379|10579|1
LNO||Leonora|AU|-2888|12132|1
LNS||Lancaster|US|4012|-7630|1
LNU|Robert Atty Bessing|Malinau|ID|358|11662|0
LNV||Londolovit|PG|-304|15263|0
LNX|Smolensk North|Smolensk|RU|5482|3202|0
LNY|Lanai|Lanai City|US|2079|-15695|1
LNZ|Linz-Hörsching|Linz|AT|4824|1419|2|Blue Danube Airport, Vogler Air Base, Fliegerhorst Vogler
LOD||Longana|VU|-1531|16797|0
LOE||Loei|TH|1744|10172|1
LOH|Ciudad de Catamayo|La Toma|EC|-400|-7937|0
LOK||Lodwar|KE|312|3561|0
LOL|Derby Field|Lovelock|US|4007|-11857|0
LOO|Laghouat - Molay Ahmed Medeghri|Laghouat|DZ|3376|293|1
LOP|Lombok|Mataram|ID|-876|11628|2|Zainuddin Abdul Madjid, Praya
LOS|Murtala Muhammed|Lagos|NG|658|332|2
LOU|Bowman Field|Louisville|US|3823|-8566|0
LOV||Monclova|MX|2696|-10147|0
LOZ|London-Corbin|London|US|3708|-8408|0
LPA|Gran Canaria|Las Palmas|ES|2793|-1539|2|Canary Islands, Las Palmas Airport, Gando Airport
LPB|El Alto|La Paz / El Alto|BO|-1651|-6819|2
LPD||La Pedrera|CO|-132|-6958|0
LPF|Liupanshui Yuezhao|Liupanshui|CN|2661|10498|1
LPG||La Plata|AR|-3497|-5789|0
LPI|Linköping City|Linköping|SE|5840|1568|2
LPK||Lipetsk|RU|5270|3954|0
LPL|Liverpool John Lennon|Liverpool|GB|5333|-285|2
LPM||Lamap|VU|-1646|16783|0
LPP||Lappeenranta|FI|6104|2814|2
LPQ||Luang Phabang|LA|1990|10217|2
LPS|Lopez Island|Lopez|US|4848|-12294|0
LPT||Lampang|TH|1827|9950|1
LPU|Long Apung|Long Apung-Borneo Island|ID|171|11497|0
LPX||Liepāja|LV|5652|2110|0
LPY|Le Puy-Loudes Airfield|Chaspuzac|FR|4508|376|0
LQM|Caucaya|Puerto Leguízamo|CO|-18|-7477|0
LRD||Laredo|US|2754|-9946|1
LRE||Longreach|AU|-2343|14428|1
LRF|Little Rock Air Force Base|Little Rock|US|3492|-9215|0
LRH|La Rochelle Île de Ré|La Rochelle|FR|4618|-120|1
LRL||Niamtougou|TG|977|109|0
LRM|Casa De Campo|La Romana|DO|1845|-6891|2
LRR||Lar|IR|2767|5438|1
LRS|Leros|Leros Island|GR|3718|2680|0
LRT|Lorient South Brittany (Bretagne Sud)|Lorient|FR|4776|-344|0
LRU||Las Cruces|US|3229|-10692|1
LRV|Los Roques|Gran Roque Island|VE|1195|-6667|0
LSA||Losuia|PG|-851|15108|0
LSC|La Florida|La Serena-Coquimbo|CL|-2992|-7120|1
LSE||La Crosse|US|4388|-9126|1
LSF|Lawson Army Air Field|Fort Benning|US|3233|-8499|0
LSG||Leshan|CN|2944|10375|1
LSH||Lashio|MM|2298|9775|1
LSI|Sumburgh|Lerwick|GB|5988|-130|1
LSL||Los Chiles|CR|1104|-8471|0
LSP|Josefa Camejo|Paraguaná|VE|1178|-7015|1
LSR|Alas Leuser|Kutacane|ID|339|9786|1
LST||Launceston|AU|-4154|14721|1
LSV|Nellis Air Force Base|Las Vegas|US|3624|-11503|0
LSW|Malikus Saleh|Lhok Seumawe-Sumatra Island|ID|523|9695|0
LSX|Lhok Sukon|Lhok Sukon-Sumatra Island|ID|507|9726|0
LSY||Lismore|AU|-2883|15326|1
LTA||Tzaneen|ZA|-2382|3033|0
LTD||Ghadames|LY|3015|970|1
LTH|Long Thanh|Ho Chi Minh City|VN|1077|10704|0
LTI||Altai|MN|4638|9622|1
LTJ|Bayingolin Luntai|Luntai|CN|4159|8428|1
LTK||Latakia|SY|3540|3595|0
LTM||Lethem|GY|337|-5979|1
LTN|London Luton|Luton|GB|5187|-37|2
LTO||Loreto|MX|2599|-11135|2
LTQ|Le Touquet-Côte d'Opale|Le Touquet-Paris-Plage|FR|5052|162|0
LTS|Altus Air Force Base|Altus|US|3467|-9927|0
LTT|La Môle|Saint-Tropez|FR|4321|648|0
LTU|Murod Kond|Latur|IN|1841|7646|1
LTX|Cotopaxi|Latacunga|EC|-91|-7862|1
LUA|Tenzing-Hillary|Lukla|NP|2769|8673|1
LUD||Luderitz|NA|-2669|1524|1
LUF|Luke Air Force Base|Glendale|US|3353|-11238|0
LUG||Lugano|CH|4600|891|1
LUH||Ludhiana|IN|3085|7595|0
LUK||Cincinnati|US|3910|-8442|1
LUM|Dehong Mangshi|Dehong|CN|2440|9853|1
LUN|Kenneth Kaunda|Lusaka|ZM|-1533|2845|2
LUO||Luena|AO|-1177|1990|0
LUP||Kalaupapa|US|2121|-15697|0
LUQ|Brigadier Mayor D Cesar Raul Ojeda|San Luis|AR|-3327|-6636|1
LUR|Cape Lisburne LRRS|Cape Lisburne|US|6888|-16611|1
LUV|Karel Sadsuitubun|Langgur|ID|-576|13276|1
LUW|Syukuran Aminuddin Amir|Luwok|ID|-104|12277|0
LUX|Luxembourg-Findel|Luxembourg|LU|4963|621|2
LUZ||Lublin|PL|5124|2271|2
LVA|Laval-Entrammes|Laval|FR|4803|-74|0
LVI|Harry Mwanga Nkumbula|Livingstone|ZM|-1782|2582|2
LVM|Mission Field|Livingston|US|4570|-11045|0
LVO||Laverton|AU|-2861|12243|0
LVP|Lavan|Lavan Airport|IR|2681|5335|0
LVS||Las Vegas|US|3565|-10514|0
LWB|Greenbrier Valley|Lewisburg|US|3786|-8040|1
LWK|Lerwick / Tingwall|Lerwick|GB|6019|-124|0
LWM||Lawrence|US|4272|-7112|0
LWN|Shirak|Gyumri|AM|4075|4386|2
LWO||Lviv|UA|4981|2396|0
LWR|Leeuwarden Air Base|Leeuwarden|NL|5323|576|0
LWS|Lewiston Nez Perce County|Lewiston|US|4637|-11701|1
LWT||Lewistown|US|4705|-10947|0
LWY||Lawas|MY|485|11541|0
LXA|Lhasa Gonggar|Lhasa|CN|2930|9091|2
LXG||Luang Namtha|LA|2097|10140|0
LXR||Luxor|EG|2567|3271|2
LXS|Limnos|Limnos Island|GR|3992|2524|0
LYA|Luoyang Beijiao|Luoyang|CN|3474|11239|2
LYB|Edward Bodden Little Cayman Airfield|Blossom Village|KY|1966|-8009|0
LYC||Lycksele|SE|6455|1872|1
LYG|Lianyungang Huaguoshan|Lianyungang|CN|3441|11918|2
LYH||Lynchburg|US|3733|-7920|1
LYI|Linyi Qiyang|Linyi|CN|3505|11841|1
LYN|Lyon Bron|Lyon|FR|4573|494|0
LYP||Faisalabad|PK|3136|7300|2
LYR|Svalbard|Longyearbyen|NO|7825|1547|1
LYS|Lyon Saint-Exupéry|Lyon|FR|4573|509|2|Satolas
LYU||Ely|US|4782|-9183|0
LYX|Lydd London Ashford|Romney Marsh|GB|5096|94|0
LZC||Lázaro Cárdenas|MX|1800|-10222|0
LZG|Langzhong Gucheng|Nanchong|CN|3150|10603|1
LZH|Liuzhou Bailian|Liuzhou|CN|2421|10939|1
LZN|Matsu Nangan|Matsu|TW|2616|11996|1
LZO|Luzhou Yunlong|Luzhou|CN|2903|10547|1
LZY|Nyingchi Mainling|Nyingchi|CN|2930|9434|1
MAA||Chennai|IN|1299|8017|2|Madras
MAB|João Correa da Rocha|Marabá|BR|-537|-4914|1
MAD|Adolfo Suárez Madrid-Barajas|Madrid|ES|4049|-357|2
MAF|Midland International Air and Space Port|Midland|US|3194|-10220|1
MAG||Madang|PG|-521|14579|1
MAH|Menorca|Mahón|ES|3986|422|2
MAJ|Marshall Islands|Majuro Atoll|MH|707|17127|2
MAK||Malakal|SS|956|3165|1
MAM|General Servando Canales|Matamoros|MX|2577|-9753|1
MAN||Manchester|GB|5335|-228|2|Ringway Airport, RAF Ringway
MAO|Eduardo Gomes|Manaus|BR|-304|-6005|2
MAQ||Mae Sot|TH|1670|9855|1
MAR|La Chinita|Maracaibo|VE|1056|-7173|2
MAS|Momote|Manus Island|PG|-206|14742|1
MAU||Maupiti|PF|-1643|-15224|1
MAX||Ouro Sogui|SN|1559|-1332|0
MAY|Clarence A. Bain|Mangrove Cay|BS|2429|-7768|0
MAZ|Eugenio Maria De Hostos|Mayaguez|PR|1826|-6715|1
MBA|Moi|Mombasa|KE|-403|3959|2|Port Reitz
MBD|George Dick Montshioa|Mafeking|ZA|-2580|2555|1
MBE||Monbetsu|JP|4430|14340|1
MBG||Mobridge|US|4555|-10041|0
MBI|Songwe|Mbeya|TZ|-892|3327|1
MBJ|Sangster|Montego Bay|JM|1850|-7791|2
MBL|Manistee County Blacker|Manistee|US|4427|-8625|0
MBO||Mamburao|PH|1321|12061|0
MBS|MBS|Bay City|US|4353|-8408|1
MBT|Moises R. Espinosa|Masbate|PH|1237|12363|1
MBW|Melbourne Moorabbin|Melbourne|AU|-3798|14510|1
MBX|Maribor Edvard Rusjan|Maribor|SI|4648|1569|1
MCB|McComb-Pike County|McComb|US|3118|-9047|0
MCC|McClellan Airfield|Sacramento|US|3867|-12140|0
MCE|Merced Regional Macready Field|Merced|US|3728|-12051|1
MCF|MacDill Air Force Base|Tampa|US|2785|-8252|0
MCG||McGrath|US|6295|-15561|1
MCI||Kansas City|US|3930|-9471|2
MCJ|Jorge Isaac|La Mina-Maicao|CO|1123|-7249|0
MCK|McCook Ben Nelson|McCook|US|4021|-10059|1
MCM|Monaco Heliport|Monaco|MC|4373|742|0
MCN|Middle Georgia|Macon|US|3269|-8365|1
MCO||Orlando|US|2843|-8131|2|Disney World, Epcot Center
MCP|Macapá - Alberto Alcolumbre|Macapá|BR|5|-5107|1
MCS||Monte Caseros|AR|-3027|-5764|0
MCT||Muscat|OM|2360|5829|2|Masqat, Seeb
MCU|Montluçon-Guéret|Lépaud|FR|4622|236|0
MCV||McArthur River Mine|AU|-1644|13608|0
MCW||Mason City|US|4316|-9333|1
MCX|Makhachkala Uytash|Makhachkala|RU|4282|4765|2
MCY||Sunshine Coast|AU|-2659|15308|2
MCZ|Zumbi dos Palmares|Maceió|BR|-951|-3579|2
MDC|Sam Ratulangi|Manado|ID|155|12493|2
MDE|Jose Maria Córdova|Medellín|CO|616|-7542|2
MDG|Mudanjiang Hailang|Mudanjiang|CN|4453|12957|1
MDH|Southern Illinois|Murphysboro|US|3778|-8925|0
MDI||Makurdi|NG|770|861|1
MDK||Mbandaka|CD|2|1829|1
MDL||Mandalay|MM|2170|9598|2
MDQ|Ástor Piazzola|Mar del Plata|AR|-3793|-5757|1
MDT||Harrisburg|US|4019|-7676|2|Lancaster, York, Middletown
MDU||Mendi|PG|-615|14366|1
MDW|Chicago Midway|Chicago|US|4179|-8775|2
MDY|Henderson Field|Sand Island|UM|2820|-17738|0
MDZ|Governor Francisco Gabrielli|Mendoza|AR|-3283|-6879|2
MEA|Macaé Benedito Lacerda|Macaé|BR|-2234|-4177|0
MEB|Melbourne Essendon|Melbourne|AU|-3773|14490|1
MEC|Eloy Alfaro|Manta|EC|-95|-8068|1
MED|Prince Mohammad Bin Abdulaziz|Medina|SA|2455|3971|2|Medinah
MEE||Maré|NC|-2148|16804|1
MEG||Malanje|AO|-953|1631|1
MEH||Mehamn|NO|7103|2783|1
MEI|Key Field / Meridian|Meridian|US|3233|-8875|1
MEK|Bassatine|Meknes|MA|3388|-552|0
MEL||Melbourne|AU|-3767|14484|2|Melbourne International, Tullamarine
MEM|Frederick W. Smith|Memphis|US|3504|-8998|2
MEN|Mende-Brenoux Airfield|Mende/Brénoux|FR|4450|353|0
MEQ|Cut Nyak Dhien|Kuala Pesisir|ID|404|9625|1
MER|Castle|Merced|US|3738|-12057|0
MES|Soewondo Air Force Base|Medan|ID|356|9867|0
MEU|Monte Dourado - Serra do Areão|Almeirim|BR|-89|-5260|0
MEX|Mexico City Benito Juárez|Mexico City|MX|1944|-9907|2
MFA|Mafia|Kilindoni|TZ|-792|3967|0
MFD|Mansfield Lahm|Mansfield|US|4082|-8252|0
MFE|McAllen Miller|McAllen|US|2618|-9824|1
MFG||Muzaffarabad|PK|3434|7351|0
MFH||Mesquite|US|3683|-11406|0
MFJ||Moala|FJ|-1857|17995|0
MFK|Matsu Beigan|Matsu|TW|2622|12000|1
MFM||Macau|MO|2215|11359|2
MFQ||Maradi|NE|1350|713|0
MFR|Rogue Valley International-Medford|Medford|US|4237|-12287|1
MFU||Mfuwe|ZM|-1326|3194|2
MGA|Augusto C. Sandino (Managua)|Managua|NI|1214|-8617|2
MGB||Mount Gambier|AU|-3774|14078|1
MGC||Michigan City|US|4170|-8682|1
MGE|Dobbins Air Reserve Base|Marietta|US|3392|-8452|0
MGF|Regional de Maringá - Sílvio Name Júnior|Maringá|BR|-2348|-5202|1
MGH||Margate|ZA|-3086|3034|1
MGL||Mönchengladbach|DE|5123|650|0
MGM|Montgomery Regional (Dannelly Field)|Montgomery|US|3230|-8639|1
MGN|Baracoa|Magangué|CO|928|-7485|0
MGQ|Aden Adde|Mogadishu|SO|201|4530|2
MGT|Milingimbi|Milingimbi Island|AU|-1209|13489|0
MGW||Morgantown|US|3964|-7992|1
MGZ|Myeik|Mkeik|MM|1244|9862|1
MHC|Mocopulli|Dalcahue|CL|-4234|-7372|0
MHD||Mashhad|IR|3623|5964|2
MHG|Mannheim-City|Mannheim|DE|4947|851|1
MHH|Leonard M. Thompson|Marsh Harbour|BS|2651|-7708|1
MHK||Manhattan|US|3914|-9667|1
MHM||Manaoba|SB|-833|16080|0
MHQ||Mariehamn|FI|6012|1990|1
MHR|Sacramento Mather|Sacramento|US|3855|-12130|0
MHT|Manchester-Boston|Manchester|US|4293|-7144|1
MHU||Mount Hotham|AU|-3705|14733|1
MHV|Mojave Air & Space Port|Mojave|US|3506|-11815|0
MHX||Manihiki Island|CK|-1038|-16100|0
MHZ|RAF Mildenhall|Bury Saint Edmunds|GB|5236|49|0
MIA||Miami|US|2580|-8029|2|South Florida, Wilcox Field, Pan American Field
MIB|Minot Air Force Base|Minot|US|4842|-10136|0
MID|Manuel Crescencio Rejón|Mérida|MX|2093|-8965|2
MIE|Delaware County Johnson Field|Muncie|US|4024|-8540|0
MIG|Mianyang Nanjiao|Mianyang|CN|3143|10474|1
MII|Frank Miloye Milenkowichi-Marília State|Marília|BR|-2220|-4993|1
MIJ||Mili Island|MH|608|17173|0
MIK||Mikkeli|FI|6169|2720|0
MIM||Merimbula|AU|-3691|14990|1
MIR|Monastir Habib Bourguiba|Monastir|TN|3576|1075|1
MIS||Misima Island|PG|-1069|15284|0
MIU||Maiduguri|NG|1185|1308|2
MIV||Millville|US|3937|-7507|0
MJC||Man|CI|727|-759|0
MJD||Moenjodaro|PK|2734|6814|0
MJE||Majkin|MH|816|16817|0
MJF||Mosjøen|NO|6578|1321|1
MJI|Mitiga|Tripoli|LY|3289|1329|2|Mellaha Army Airfield, Okba Ben Nafi Air Base
MJK|Shark Bay|Denham|AU|-2590|11358|1
MJL|Mouilla Ville|Mouila|GA|-185|1106|0
MJM||Mbuji Mayi|CD|-612|2357|1
MJN|Amborovy|Mahajanga|MG|-1567|4635|2
MJT||Mytilene|GR|3906|2660|1
MJY||Motygino|RU|5818|9475|0
MJZ||Mirny|RU|6253|11404|1
MKC|Charles B. Wheeler Downtown|Kansas City|US|3912|-9459|0
MKE|General Mitchell|Milwaukee|US|4295|-8790|2
MKG|Muskegon County|Muskegon|US|4317|-8624|1
MKK|Molokai|Kaunakakai|US|2115|-15710|1
MKL|McKellar-Sipes|Jackson|US|3560|-8892|1
MKM||Mukah|MY|288|11204|1
MKP||Makemo|PF|-1658|-14366|1
MKQ|Mopah|Merauke|ID|-852|14042|1
MKR||Meekatharra|AU|-2661|11855|1
MKU||Makokou|GA|58|1289|1
MKW|Rendani|Manokwari|ID|-89|13405|1
MKY||Mackay|AU|-2117|14918|1
MKZ||Malacca|MY|227|10225|1
MLA|Malta|Valletta|MT|3585|1449|2|Luqa Airport, Gudja, RAF Luqa
MLB|Melbourne Orlando|Melbourne|US|2810|-8064|1
MLC||Mc Alester|US|3488|-9578|0
MLE|Velana|Malé|MV|419|7353|2
MLG|Abdul Rachman Saleh|Malang|ID|-793|11271|1
MLI|Quad City|Moline|US|4145|-9051|1
MLL|Marshall Don Hunter Sr|Marshall|US|6186|-16203|0
MLM|General Francisco J. Mujica|Morelia|MX|1985|-10103|2
MLN||Melilla|ES|3528|-296|1
MLO|Milos|Milos Island|GR|3670|2448|0
MLS||Miles City|US|4643|-10589|0
MLU||Monroe|US|3251|-9204|1
MLW|Spriggs Payne|Monrovia|LR|629|-1076|1
MLX|Malatya Erhaç|Malatya|TR|3844|3809|1
MLY||Manley Hot Springs|US|6499|-15064|0
MMB|Memanbetsu|Ōzora|JP|4388|14416|1
MMD||Minamidaito|JP|2585|13126|1
MME|Teesside|Darlington|GB|5451|-143|1
MMG||Mount Magnet|AU|-2812|11784|1
MMH|Mammoth Yosemite|Mammoth Lakes|US|3763|-11884|1
MMJ|Shinshu-Matsumoto|Matsumoto|JP|3617|13792|1
MMK|Emperor Nicholas II Murmansk|Murmansk|RU|6878|3275|2
MMO|Maio|Vila do Maio|CV|1516|-2321|1
MMT|Mc Entire Joint National Guard Base|Eastover|US|3392|-8080|0
MMU||Morristown|US|4080|-7441|0
MMX|Malmö Sturup|Malmö|SE|5554|1338|2
MMY|Miyako|Miyakojima|JP|2478|12529|1
MMZ|Maymana Zahiraddin Faryabi|Maymana|AF|3593|6476|0
MNC||Nacala|MZ|-1449|4071|1
MNF||Mana Island|FJ|-1767|17710|0
MNG||Maningrida|AU|-1206|13423|1
MNH|Mussanah|Al Masna'ah|OM|2364|5749|0
MNI|John A. Osborne|Gerald's Park|MS|1679|-6219|2|Gerald's Airport, Brades
MNJ||Mananjary|MG|-2120|4836|1
MNL|Ninoy Aquino|Manila|PH|1451|12102|2|Jesus Villamor Air Base
MNR||Mongu|ZM|-1525|2316|0
MNT|Minto Al Wright|Minto|US|6515|-14937|0
MNU||Mawlamyine|MM|1644|9766|0
MNX||Manicoré|BR|-581|-6128|1
MNY|Mono|Stirling Island|SB|-742|15557|0
MNZ|Washington Manassas Harry P. Davis Field|Manassas|US|3872|-7752|0
MOA|Orestes Acosta|Moa|CU|2065|-7492|0
MOB||Mobile|US|3069|-8824|1
MOC|Mário Ribeiro|Montes Claros|BR|-1671|-4382|1
MOD|Modesto City Co-Harry Sham Field|Modesto|US|3763|-12095|0
MOE||Momeik|MM|2309|9665|0
MOF|Frans Xavier Seda|Waioti|ID|-864|12224|0
MOG||Mong Hsat|MM|2052|9926|1
MOH|Maleo|Morowali|ID|-220|12166|0
MOI||Mitiaro Island|CK|-1984|-15770|0
MOJ|Moengo Airstrip|Moengo|SR|561|-5440|0
MOL||Molde|NO|6274|726|1
MON||Mount Cook|NZ|-4376|17013|0
MOQ||Morondava|MG|-2028|4432|1
MOT||Minot|US|4826|-10128|1
MOU||Mountain Village|US|6210|-16368|0
MOV||Moranbah|AU|-2206|14808|1
MOZ|Moorea Temae|Moorea-Maiao|PF|-1749|-14976|1
MPA||Katima Mulilo|NA|-1763|2418|1
MPC||Muko Muko|ID|-254|10109|0
MPH|Godofredo P. Ramos|Caticlan|PH|1192|12195|1
MPL|Montpellier-Méditerranée|Montpellier|FR|4358|396|2
MPM||Maputo|MZ|-2592|3257|2
MPN||Mount Pleasant|FK|-5182|-5845|1
MPV|Edward F Knapp State|Barre/Montpelier|US|4420|-7256|0
MPW||Mariupol|UA|4708|3745|0
MPY||Maripasoula|GF|366|-5404|1
MQC||Miquelon|PM|4710|-5638|0
MQF||Magnitogorsk|RU|5339|5876|2
MQH||Minaçu|BR|-1355|-4820|0
MQJ|Moma|Khonuu|RU|6645|14326|1
MQL||Mildura|AU|-3423|14209|1
MQM||Mardin|TR|3722|4063|1
MQN||Mo i Rana|NO|6636|1430|1
MQP|Kruger Mpumalanga|Mbombela|ZA|-2538|3111|2
MQQ||Moundou|TD|863|1607|0
MQS|Mustique|Lovell|VC|1289|-6118|1
MQT|Marquette Sawyer|Marquette|US|4635|-8740|1
MQU||Mariquita|CO|521|-7488|0
MQX|Mekele Alula Aba Nega|Mekele|ET|1347|3953|1
MQY||Smyrna|US|3601|-8652|0
MRA||Misrata|LY|3233|1506|0
MRB|Eastern WV|Martinsburg|US|3940|-7798|0
MRD|Alberto Carnevalli|Mérida|VE|858|-7116|0
MRE|Mara Serena Lodge Airstrip|Serena|KE|-140|3501|1
MRG||Mareeba|AU|-1707|14542|0
MRI|Merrill Field|Anchorage|US|6121|-14984|1
MRO|Hood|Masterton|NZ|-4097|17563|0
MRQ|Marinduque|Gasan|PH|1336|12183|0
MRR|Jose Maria Velasco Ibarra|Macará|EC|-438|-7994|0
MRS|Marseille Provence|Marseille|FR|4344|521|2
MRU|Sir Seewoosagur Ramgoolam|Port Louis|MU|-2043|5768|2
MRV|Mineralnye Vody|Mineralnyye Vody|RU|4423|4308|2
MRW|Lolland Falster Maribo|Rødby|DK|5470|1144|0
MRX||Mahshahr|IR|3056|4915|1
MRY||Monterey|US|3659|-12184|1
MRZ||Moree|AU|-2950|14985|1
MSA||Muskrat Dam|CA|5344|-9176|0
MSH|RAFO Masirah|Masirah|OM|2068|5889|0
MSJ||Misawa|JP|4070|14137|1
MSL|Northwest Alabama|Muscle Shoals|US|3475|-8761|1
MSN|Dane County Regional Truax Field|Madison|US|4314|-8934|1
MSO|Missoula Montana|Missoula|US|4692|-11409|1
MSP|Minneapolis-Saint Paul|Minneapolis|US|4488|-9322|2
MSQ|Minsk National|Minsk|BY|5389|2804|2
MSR||Muş|TR|3875|4166|1
MSS||Massena|US|4494|-7484|1
MST|Maastricht Aachen|Maastricht|NL|5091|577|2
MSU|Moshoeshoe I|Maseru|LS|-2946|2755|2|Mazenod
MSW||Massawa|ER|1567|3937|0
MSY|Louis Armstrong New Orleans|New Orleans|US|2999|-9026|2
MSZ|Welwitschia Mirabilis|Moçâmedes|AO|-1526|1215|1
MTC|Selfridge Air National Guard Base|Mount Clemens|US|4261|-8284|0
MTF||Mizan Teferi|ET|696|3555|0
MTH|Florida Keys Marathon|Marathon|US|2473|-8105|0
MTJ||Montrose|US|3851|-10789|1
MTM|Metlakatla Seaplane Base|Metlakatla|US|5513|-13158|0
MTN|Martin State|Baltimore|US|3933|-7641|0
MTP||Montauk|US|4108|-7192|0
MTR|Los Garzones|Montería|CO|882|-7583|1
MTS|Matsapha|Manzini|SZ|-2653|3131|0
MTT|Minatitlán/Coatzacoalcos|Minatitlán|MX|1810|-9458|1
MTY||Monterrey|MX|2578|-10011|2|General Mariano Escobedo, Apodaca
MTZ|Bar Yehuda Airfield|Masada|IL|3133|3539|0
MUA||Munda|SB|-833|15726|1
MUB||Maun|BW|-1997|2343|2
MUC||Munich|DE|4835|1179|2
MUD||Mueda|MZ|-1167|3956|0
MUE|Waimea Kohala|Waimea|US|2000|-15567|1
MUH|Mersa Matruh|Matruh|EG|3132|2722|2
MUI|Muir Army Air Field (Fort Indiantown Gap)|Fort Indiantown Gap|US|4044|-7657|0
MUK|Mauke|Mauke Island|CK|-2014|-15735|0
MUN|José Tadeo Monagas|Maturín|VE|975|-6315|1
MUO|Mountain Home Air Force Base|Mountain Home|US|4304|-11587|0
MUR||Marudi|MY|418|11433|1
MUW||Ghriss|DZ|3521|15|0
MUX||Multan|PK|3020|7142|2|Multan Air Base
MUZ||Musoma|TZ|-150|3380|0
MVA|Mývatn|Myvatn|IS|6566|-1692|0
MVB|M'Vengue El Hadj Omar Bongo Ondimba|Franceville|GA|-166|1344|1
MVD|Carrasco General Cesáreo L. Berisso|Montevideo|UY|-3484|-5603|2
MVF|Dix-Sept Rosado|Mossoró|BR|-520|-3736|1
MVP|Fabio Alberto Leon Bentley|Mitú|CO|125|-7023|1
MVQ||Mogilev|BY|5395|3010|1
MVR|Salak|Maroua|CM|1045|1426|1
MVT||Mataiva|PF|-1487|-14871|1
MVY||Martha's Vineyard|US|4139|-7061|0
MVZ||Masvingo|ZW|-2006|3086|0
MWA|Veterans|Marion|US|3775|-8902|1
MWD|Mianwali Air Base|Mianwali|PK|3256|7157|0
MWE||Merowe|SD|1844|3184|0
MWH|Grant County|Moses Lake|US|4721|-11932|0
MWL||Mineral Wells|US|3278|-9806|1
MWQ||Magway|MM|2017|9494|0
MWX|Muan|Gwangju|KR|3499|12638|2|Mokpo
MWZ||Mwanza|TZ|-245|3294|2
MXF|Maxwell Air Force Base|Montgomery|US|3238|-8637|0
MXH||Moro|PG|-636|14324|0
MXI|Mati National|Mati|PH|695|12627|0
MXJ||Minna|NG|965|646|0
MXL|General Rodolfo Sánchez Taboada|Mexicali|MX|3263|-11524|1
MXM||Morombe|MG|-2175|4337|0
MXN|Morlaix-Ploujean|Morlaix/Ploujean|FR|4860|-382|0
MXP|Milan Malpensa|Milan|IT|4563|873|2|Silvio Berlusconi
MXV||Mörön|MN|4966|10010|1
MXW||Mandalgobi|MN|4574|10627|0
MXX||Mora|SE|6096|1451|1
MXZ|Meizhou Meixian Changgangji|Meizhou|CN|2426|11610|0
MYA||Moruya|AU|-3590|15014|1
MYC|Escuela Mariscal Sucre|Maracay|VE|1025|-6765|0
MYD||Malindi|KE|-323|4010|1
MYE||Miyakejima|JP|3407|13956|1
MYG|Mayaguana|Abraham Bay Settlement|BS|2238|-7301|1
MYI||Murray Island|AU|-992|14405|0
MYJ||Matsuyama|JP|3383|13270|2
MYK||May Creek|US|6134|-14269|0
MYL||McCall|US|4489|-11610|1
MYP||Mary|TM|3762|6190|1
MYQ|Mysore|Mysuru|IN|1223|7665|1
MYR||Myrtle Beach|US|3368|-7893|2
MYT||Myitkyina|MM|2538|9735|1
MYU||Mekoryuk|US|6037|-16627|1
MYV|Yuba County|Marysville|US|3910|-12157|0
MYW||Mtwara|TZ|-1034|4018|1
MYY||Miri|MY|432|11399|1
MZB|Mocímboa da Praia|Mocimboa|MZ|-1136|4035|0
MZG|Penghu Magong|Huxi|TW|2357|11963|2|Makung
MZH|Amasya Merzifon|Amasya|TR|4083|3552|1
MZI||Mopti|ML|1451|-408|1
MZL|La Nubia|Manizales|CO|503|-7546|1
MZO|Sierra Maestra|Manzanillo|CU|2029|-7709|1
MZQ||Mkuze|ZA|-2763|3204|1
MZR||Mazar-i-Sharif|AF|3670|6721|2|Mazari Sharif
MZS||Moradabad|IN|2882|7892|1
MZT|General Rafael Buelna|Mazatlàn|MX|2316|-10626|2
MZU||Muzaffarpur|IN|2612|8531|0
MZV||Mulu|MY|405|11481|1
MZW||Mecheria|DZ|3354|-24|1
NAA||Narrabri|AU|-3032|14983|1
NAG|Dr. Babasaheb Ambedkar|Nagpur|IN|2109|7905|2|Sonegaon Airport
NAH|Naha|Tabukan Utara|ID|368|12553|1
NAJ||Nakhchivan|AZ|3919|4546|2|Nakhichevan Airport
NAK||Nakhon Ratchasima|TH|1495|10231|0
NAL||Nalchik|RU|4351|4364|1
NAM||Namniwel|ID|-314|12698|1
NAN||Nadi|FJ|-1776|17744|2
NAO|Nanchong Gaoping|Nanchong|CN|3080|10616|0
NAP||Naples|IT|4089|1429|2|Capodichino Airport
NAQ||Qaanaaq|GL|7749|-6939|1
NAS|Lynden Pindling|Nassau|BS|2504|-7747|2|Windsor Field
NAT|Rio Grande do Norte/São Gonçalo do Amarante-Governador Aluízio Alves|Natal|BR|-577|-3537|2
NAU||Napuka Island|PF|-1418|-14127|0
NAV|Nevşehir Kapadokya|Nevşehir|TR|3877|3453|2
NAW||Narathiwat|TH|652|10174|1
NBC|Begishevo|Nizhnekamsk|RU|5556|5209|1
NBE|Enfidha - Hammamet|Enfidha|TN|3608|1044|1
NBG|New Orleans NAS JRB/Alvin Callender Field|New Orleans|US|2983|-9004|0
NBJ|Dr. Antonio Agostinho Neto|Luanda|AO|-905|1350|2
NBN|Annobón|San Antonio de Palé|GQ|-141|562|0
NBO|Jomo Kenyatta|Nairobi|KE|-132|3693|2|Jkia Airport, Embakasi Airport
NBS|Changbaishan|Baishan|CN|4207|12760|1
NBW|Leeward Point Field|Guantanamo Bay Naval Station|CU|1991|-7521|0
NBX|Douw Aturure|Nabire|ID|-340|13539|0
NCA||North Caicos|TC|2192|-7194|1
NCE|Nice-Côte d'Azur|Nice|FR|4366|722|2
NCL||Newcastle|GB|5504|-169|2
NCN|Chenega Bay|Chenega|US|6008|-14799|0
NCO|Quonset State|North Kingstown|US|4160|-7141|0
NCS||Newcastle|ZA|-2777|2998|0
NCU||Nukus|UZ|4249|5962|2|Nokis
NCY|Annecy Meythet airport|Annecy|FR|4593|610|1
NDB||Nouadhibou|MR|2093|-1703|2
NDC||Nanded|IN|1918|7732|1
NDD||Sumbe|AO|-1117|1385|0
NDG|Qiqihar Sanjiazi|Qiqihar|CN|4723|12391|2
NDJ||N'Djamena|TD|1213|1503|2|Ndjamena Hassan Djamous
NDR|Nador Al Aaroui|Al Aaroui|MA|3499|-303|2|Arwi
NDU||Rundu|NA|-1796|1972|1
NDY||Sanday|GB|5925|-258|0
NEC||Necochea|AR|-3849|-5882|1
NEL|Lakehurst Maxfield Field|Lakehurst|US|4003|-7435|0
NER|Chulman|Neryungri|RU|5691|12491|1
NEU||Sam Neua|LA|2042|10407|0
NEV|Vance W. Amory|Charlestown|KN|1721|-6259|1
NEW|Lakefront|New Orleans|US|3004|-9003|0
NFG||Nefteyugansk|RU|6111|7265|0
NFL|Fallon Naval Air Station|Fallon|US|3942|-11870|0
NGA||Young|AU|-3426|14825|0
NGB|Ningbo Lishe|Ningbo|CN|2983|12146|2
NGE|N'Gaoundéré|Ngaoundéré|CM|736|1356|1
NGF|Kaneohe Bay MCAS (Marion E. Carl Field)|Kaneohe|US|2145|-15777|0
NGI||Ngau|FJ|-1812|17934|0
NGK||Nogliki|RU|5178|14314|0
NGO|Chubu Centrair|Nagoya|JP|3486|13680|2
NGP|Naval Air Station Corpus Christi Truax Field|Corpus Christi|US|2769|-9729|0
NGQ|Ngari Gunsa|Shiquanhe|CN|3210|8005|1
NGS||Nagasaki|JP|3292|12991|2
NGU|Norfolk Naval Station (Chambers Field)|Norfolk|US|3694|-7629|0
NHD|Al Minhad Air Base|Dubai|AE|2503|5537|0
NHK|Patuxent River Naval Air Station (Trapnell Field)|Patuxent River|US|3829|-7641|0
NHT|RAF Northolt|Northolt|GB|5155|-42|0
NHV||Nuku Hiva|PF|-880|-14023|1
NHZ|Brunswick Executive|Brunswick|US|4389|-6994|0
NIB||Nikolai|US|6302|-15436|0
NIM|Diori Hamani|Niamey|NE|1348|218|2
NIP|Jacksonville Naval Air Station (Towers Field)|Jacksonville|US|3024|-8168|0
NIQ|Niaqornat Heliport|Niaqornat|GL|7079|-5366|0
NIT|Niort - Marais Poitevin|Niort/Souché|FR|4631|-39|0
NIU|Naiu|Naiu Atoll|PF|-1612|-14637|0
NJA|JMSDF Atsugi Air Base / Naval Air Facility Atsugi|Ayase / Yamato|JP|3545|13945|0
NJC||Nizhnevartovsk|RU|6095|7648|2
NJF|Al Najaf|Najaf|IQ|3199|4441|2
NJK|El Centro NAF|El Centro|US|3283|-11567|0
NKC|Nouakchott-Oumtounsy|Nouakchott|MR|1831|-1597|2
NKG|Nanjing Lukou|Nanjing|CN|3174|11887|2
NKI|Naukati Bay Seaplane Base|Tuxekan Island|US|5585|-13323|0
NKM||Nagoya|JP|3526|13692|1
NKT|Şırnak Şerafettin Elçi|Şırnak|TR|3736|4206|1
NKW|Naval Support Facility Diego Garcia|Diego Garcia|IO|-731|7241|0
NKX|Miramar Marine Corps Air Station - Mitscher Field|San Diego|US|3287|-11714|0
NLA|Simon Mwansa Kapwepwe|Ndola|ZM|-1297|2852|2
NLC|Lemoore Naval Air Station (Reeves Field)|Lemoore|US|3633|-11995|0
NLD|Quetzalcóatl|Nuevo Laredo|MX|2744|-9957|1
NLF||Darnley Island|AU|-958|14378|0
NLG||Nelson Lagoon|US|5601|-16116|0
NLH|Ninglang Luguhu|Ninglang|CN|2754|10076|1
NLI|Nikolayevsk-na-Amure|Nikolayevsk-na-Amure Airport|RU|5315|14065|1
NLK|Norfolk Island|Burnt Pine|NF|-2904|16794|1
NLO|Ndolo|N'dolo|CD|-433|1533|0
NLT|Xinyuan Nalati|Xinyuan|CN|4343|8338|1
NLU|Felipe Ángeles|Mexico City|MX|1974|-9902|2|Santa Lucia AFB, Zumpango
NLV||Mykolaiv|UA|4706|3192|0
NMA||Namangan|UZ|4098|7156|1
NMB||Daman|IN|2043|7284|0
NMC||Normans Cay|BS|2459|-7682|0
NME||Nightmute|US|6047|-16470|0
NMF|Maafaru|Noonu Atoll|MV|582|7347|1
NMI|Navi Mumbai|Mumbai|IN|1898|7307|2|D. B. Patil, new airport
NMS||Namsang|MM|2089|9774|0
NNA|Kenitra Air Base|Kenitra|MA|3430|-660|0
NNB|Santa Ana|Santa Ana Island|SB|-1085|16245|0
NNG|Nanning Wuxu|Nanning|CN|2260|10818|2|Nanning Wuxu Air Base
NNM||Naryan Mar|RU|6764|5312|1
NNR|Connemara|Inverin|IE|5323|-947|0
NNT||Nan|TH|1881|10078|1
NNY|Nanyang Jiangying|Nanyang|CN|3298|11262|0
NOA|Naval Air Station Nowra - HMAS Albatross|Nowra Hill|AU|-3495|15054|0
NOB|Nosara|Nicoya|CR|998|-8565|1
NOC|Ireland West|Charlestown|IE|5391|-882|2|Connaught
NOD|Norden-Norddeich|Norddeich|DE|5363|719|0
NOG||Nogales|MX|3123|-11098|0
NOI|Krymsk Air Base|Krymsk|RU|4496|3800|0
NOJ||Noyabrsk|RU|6318|7527|1
NOP||Sinop|TR|4202|3507|1
NOS||Nosy Be|MG|-1331|4831|2|Fascene Airport
NOU|La Tontouta|Nouméa|NC|-2201|16621|2
NOV|Albano Machado|Huambo|AO|-1281|1576|1
NOZ|Spichenkovo|Novokuznetsk|RU|5381|8688|1
NPA|Naval Air Station Pensacola Forrest Sherman Field|Pensacola|US|3035|-8732|0
NPE|Hawke's Bay|Napier|NZ|-3947|17687|1
NPL||New Plymouth|NZ|-3901|17418|1
NPO|Nanga Pinoh|Nanga Pinoh-Borneo Island|ID|-35|11175|1
NPT|Newport State|Newport|US|4153|-7128|1
NQA|Millington-Memphis|Millington|US|3536|-8987|0
NQI|Kingsville Naval Air Station|Kingsville|US|2751|-9781|0
NQN|Presidente Perón|Neuquén|AR|-3895|-6816|2
NQT|Nottingham City|Nottingham|GB|5292|-108|0
NQU|Reyes Murillo|Nuquí|CO|571|-7726|0
NQX|Naval Air Station Key West/Boca Chica Field|Key West|US|2458|-8169|0
NQY|Cornwall|Newquay|GB|5044|-500|1
NQZ|Nursultan Nazarbayev|Astana|KZ|5103|7147|2|Astana Airport
NRA||Narrandera|AU|-3470|14651|1
NRB|Naval Station Mayport / Admiral David L McDonald Field|Jacksonville|US|3039|-8142|0
NRD||Norderney|DE|5371|723|0
NRK||Norrköping|SE|5859|1625|1
NRL||North Ronaldsay|GB|5937|-243|0
NRN|Weeze (Niederrhein)|Düsseldorf|DE|5160|614|2|Niederrhein Airport, RAF Laarbruch
NRR|José Aponte de la Torre|Ceiba|PR|1825|-6564|1
NRT|Narita|Tokyo|JP|3577|14039|2|Tokyo Narita Airport
NSB|Bimini North Seaplane Base|Bimini|BS|2577|-7925|0
NSE|Whiting Field Naval Air Station - North|Milton|US|3072|-8702|0
NSH||Nowshahr|IR|3666|5146|1
NSI|Yaoundé Nsimalen|Yaoundé|CM|372|1155|2
NSK|Alykel|Norilsk|RU|6931|8733|2
NSN||Nelson|NZ|-4130|17322|1
NST||Nakhon Si Thammarat|TH|854|9994|1
NTB||Notodden|NO|5957|921|0
NTD|Point Mugu Naval Air Station (Naval Base Ventura Co)|Point Mugu|US|3412|-11912|0
NTE|Nantes Atlantique|Nantes|FR|4715|-161|2
NTG|Nantong Xingdong|Nantong|CN|3207|12098|1
NTL||Newcastle|AU|-3280|15184|2|RAAF Base Williamtown, Williamtown Airport
NTN||Normanton|AU|-1768|14107|1
NTQ|Noto Satoyama|Wajima|JP|3729|13696|1
NTR|Del Norte|Monterrey|MX|2587|-10024|0
NTT|Kuini Lavenia|Niuatoputapu|TO|-1598|-17379|0
NTU|Oceana Naval Air Station|Virginia Beach|US|3682|-7603|0
NTX|Ranai|Ranai-Natuna Besar Island|ID|391|10839|1
NTY||Pilanesberg|ZA|-2533|2717|0
NUE||Nuremberg|DE|4950|1108|2
NUI||Nuiqsut|US|7021|-15101|1
NUJ|Nojeh Air Base|Amirabad|IR|3521|4865|0
NUL||Nulato|US|6473|-15807|0
NUM|Neom Bay|Sharma|SA|2792|3529|2
NUP||Nunapitchuk|US|6091|-16244|0
NUQ|Moffett Federal Airfield|Mountain View|US|3742|-12205|0
NUS||Norsup|VU|-1608|16740|0
NUU|Nakuru Lanet|Nakuru|KE|-30|3616|0
NUW|Whidbey Island Naval Air Station (Ault Field)|Oak Harbor|US|4835|-12266|0
NUX||Novy Urengoy|RU|6607|7652|1
NVA|Benito Salas|Neiva|CO|295|-7529|1
NVI||Navoi|UZ|4012|6517|1
NVS|Nevers-Fourchambault|Nevers|FR|4700|311|0
NVT|Ministro Victor Konder|Navegantes|BR|-2688|-4865|2
NWA|Mohéli Bandar Es Eslam|Fomboni|KM|-1230|4377|0
NWI||Norwich|GB|5268|128|1
NYA||Nyagan|RU|6211|6561|1
NYG|Quantico Marine Corps Airfield / Turner Field|Quantico|US|3850|-7731|0
NYI||Sunyani|GH|736|-233|1
NYK|Nanyuki Civil|Nanyuki|KE|-6|3704|1
NYM||Nadym|RU|6548|7270|1
NYO|Stockholm Skavsta|Nyköping|SE|5879|1691|2
NYS|New York Skyports Inc Seaplane Base|New York|US|4074|-7397|0
NYT|Nay Pyi Taw|Naypyitaw|MM|1962|9620|2|Nay Pyi Taw International
NYU|Bagan|Nyaung U|MM|2118|9493|0
NZC|Maria Reiche Neuman|Nazca|PE|-1485|-7496|1
NZG||Nizhneangarsk|RU|5580|10960|0
NZH|Manzhouli Xijiao|Manzhouli|CN|4957|11733|1
NZL|Zhalantun Genghis Khan|Zhalantun|CN|4787|12277|1
NZY|North Island Naval Air Station-Halsey Field|San Diego|US|3270|-11721|0
OAG||Orange|AU|-3338|14913|0
OAI|Bagram Airfield|Bagram|AF|3495|6926|0
OAJ|Albert J Ellis|Richlands|US|3483|-7761|1
OAK|Oakland San Francisco Bay|Oakland|US|3772|-12222|2
OAL||Cacoal|BR|-1150|-6145|0
OAX|Xoxocotlán|Oaxaca|MX|1700|-9673|2
OBF|Oberpfaffenhofen|Weßling|DE|4808|1128|0
OBI|Óbidos/Tiriós|Aldeia Tiriós|BR|222|-5594|0
OBN|Oban|North Connel|GB|5646|-540|0
OBO|Tokachi-Obihiro|Obihiro|JP|4273|14322|1
OBS|Aubenas-South Ardèche|Lanas|FR|4454|437|0
OBU||Kobuk|US|6691|-15690|0
OBX||Obo|PG|-759|14132|0
OBY|Ittoqqortoormiit Heliport|Ittoqqortoormiit|GL|7049|-2197|0
OCA|Ocean Reef Club|Key Largo|US|2533|-8027|0
OCC|Francisco de Orellana|Coca|EC|-46|-7699|1
OCE||Ocean City|US|3831|-7512|1
OCJ|Ian Fleming|Boscobel|JM|1840|-7697|1
OCN||Oceanside|US|3322|-11735|0
OCS|Corisco|Corisco Island|GQ|91|933|2
OCV|Aguas Claras|Ocaña|CO|832|-7336|0
ODB||Córdoba|ES|3784|-485|1
ODE|Odense Hans Christian Andersen|Odense|DK|5548|1033|2|Beldringe
ODH|RAF Odiham|Hook|GB|5123|-94|0
ODN||Long Seridan|MY|398|11507|0
ODO||Bodaybo|RU|5787|11424|0
ODS||Odesa|UA|4643|3067|0
ODY||Oudomsay|LA|2068|10199|0
OEC|Oecusse Route of the Sandalwood|Oecussi-Ambeno|TL|-920|12434|2|Oe-Kusi Ambenu, Ocussi, Oekussi, Oekusi, Okusi
OER||Örnsköldsvik|SE|6341|1899|1
OES|Antoine de Saint Exupéry|San Antonio Oeste|AR|-4075|-6503|0
OFF|Offutt Air Force Base|Omaha|US|4112|-9591|0
OFK|Karl Stefan Memorial|Norfolk|US|4199|-9744|0
OFU||Ofu|AS|-1418|-16967|0
OGB||Orangeburg|US|3346|-8086|0
OGD|Ogden Hinckley|Ogden|US|4120|-11201|1
OGG||Kahului|US|2090|-15643|2
OGL|Eugene F. Correia|Ogle|GY|681|-5811|1
OGN||Yonaguni|JP|2447|12298|1
OGS||Ogdensburg|US|4468|-7547|1
OGU|Ordu-Giresun|Ordu|TR|4097|3809|1
OGX|Ain Beida|Ouargla|DZ|3192|541|1
OGZ|Vladikavkaz Beslan|Vladikavkaz|RU|4321|4461|1
OHA||RNZAF Base Ohakea|NZ|-4021|17539|0
OHD|Ohrid St. Paul the Apostle|Ohrid|MK|4118|2074|1
OHE|Mohe Gulian|Mohe|CN|5292|12242|1
OHO||Okhotsk|RU|5941|14306|1
OHS||Suhar|OM|2439|5663|1
OIM|Oshima|Izu Oshima|JP|3478|13936|1
OIR|Okushiri|Okushiri Island|JP|4207|13943|1
OIT||Oita|JP|3348|13174|1
OJU|Tanjung Api|Tojo Una-Una|ID|-87|12163|0
OKA||Naha|JP|2619|12764|2|Naha AFB
OKC|OKC Will Rogers World|Oklahoma City|US|3539|-9760|2
OKD|Sapporo Okadama|Sapporo|JP|4312|14138|1
OKE|Okinoerabu|Wadomari|JP|2743|12871|1
OKI|Oki Global Geopark|Okinoshima|JP|3618|13332|1
OKJ|Okayama Momotaro|Okayama|JP|3476|13385|2
OKL||Oksibil|ID|-491|14063|1
OKN||Okondja|GA|-67|1367|0
OKO|Yokota Air Base|Fussa|JP|3575|13935|0
OKR||Yorke Island|AU|-975|14341|0
OKY||Oakey Army Aviation Centre|AU|-2741|15174|1
OLA||Ørland|NO|6370|960|1
OLB|Olbia Costa Smeralda|Olbia|IT|4090|952|2
OLF|L M Clayton|Wolf Point|US|4809|-10557|1
OLH||Old Harbor|US|5722|-15327|0
OLJ|North West Santo|Olpoi|VU|-1488|16656|0
OLL|Oyo Ollombo|Oyo|CG|-123|1591|0
OLM||Olympia|US|4697|-12290|1
OLP||Olympic Dam|AU|-3048|13688|0
OLS||Nogales|US|3142|-11085|0
OLU||Columbus|US|4145|-9734|0
OLZ||Olyokminsk|RU|6040|12048|1
OMA|Eppley Airfield|Omaha|US|4130|-9589|2
OMB|Omboue Hospital|Omboue|GA|-157|926|0
OMC|Ormoc|Ormoc City|PH|1106|12457|0
OMD||Oranjemund|NA|-2859|1645|1
OME||Nome|US|6451|-16545|1
OMH||Urmia|IR|3767|4507|1
OMN||Zomin|UZ|4001|6841|1
OMO||Mostar|BA|4328|1785|2
OMR||Oradea|RO|4703|2190|2
OMS|Omsk Central|Omsk|RU|5496|7331|2|Omsk Tsentralny Airport
OND||Ondangwa|NA|-1788|1595|1
ONG||Mornington Island|AU|-1666|13918|0
ONJ|Odate Noshiro|Kitaakita|JP|4019|14037|1
ONO||Ontario|US|4402|-11701|0
ONP||Newport|US|4458|-12406|0
ONQ|Zonguldak Çaycuma|Zonguldak|TR|4151|3209|1
ONT||Ontario|US|3406|-11760|2
ONX|Enrique Adolfo Jimenez|Colón|PA|936|-7987|1
OOD||Gudai Darri Mine|AU|-2250|11908|0
OOK||Toksook Bay|US|6054|-16509|0
OOL||Gold Coast|AU|-2817|15351|2
OOM|Cooma Snowy Mountains|Cooma|AU|-3630|14897|1
OPF|Miami-Opa Locka Executive|Miami|US|2591|-8028|1
OPO|Francisco de Sá Carneiro|Porto|PT|4125|-868|2
OPP||Salinópolis|BR|-70|-4734|0
OPS|Presidente João Batista Figueiredo|Sinop|BR|-1189|-5559|0
OPU||Balimo|PG|-805|14293|1
OQN||Kokand|UZ|4045|7099|0
ORA||Orán|AR|-2315|-6433|0
ORB||Örebro|SE|5922|1504|1
ORD|Chicago O'Hare|Chicago|US|4198|-8790|2|Orchard Place
ORF||Norfolk|US|3690|-7620|2
ORG|Zorg en Hoop|Paramaribo|SR|581|-5519|0
ORH||Worcester|US|4227|-7188|1
ORI||Port Lions|US|5788|-15285|0
ORK||Cork|IE|5184|-849|2
ORL|Orlando Executive|Orlando|US|2855|-8133|0
ORN|Oran Es-Sénia (Ahmed Ben Bella)|Oran|DZ|3562|-62|2|Es Senia
ORT||Northway|US|6296|-14193|1
ORU|Juan Mendoza|Oruro|BO|-1796|-6708|2
ORV|Robert (Bob) Curtis Memorial|Noorvik|US|6682|-16102|0
ORY|Paris-Orly|Paris|FR|4873|236|2
ORZ|H.E Alfredo Martinez (Tower Hill) Airstrip|Orange Walk|BZ|1805|-8858|0
OSD|Åre Östersund|Östersund|SE|6319|1450|1
OSH|Wittman|Oshkosh|US|4398|-8856|0
OSI||Osijek|HR|4546|1881|1
OSL||Oslo|NO|6019|1110|2
OSM||Mosul|IQ|3631|4315|0
OSN|Osan Air Base|Pyeongtaek|KR|3709|12703|0
OSR|Leoš Janáček|Ostrava|CZ|4970|1811|2
OSS||Osh|KG|4061|7279|2
OST|Ostend-Bruges|Ostend|BE|5120|287|2
OSU|The Ohio State University|Columbus|US|4008|-8307|0
OSW||Orsk|RU|5107|5860|1
OSY||Namsos|NO|6447|1158|0
OTD|Raul Arias Espinoza|Contadora Island|PA|863|-7903|0
OTH|Southwest Oregon|North Bend|US|4342|-12425|1
OTI|Pitu|Gotalalamo-Morotai Island|ID|205|12832|0
OTM||Ottumwa|US|4111|-9245|0
OTP|Bucharest Henri Coandă|Bucharest|RO|4457|2610|2|Otopeni Airport
OTR|Coto 47|Corredores|CR|860|-8297|0
OTS||Anacortes|US|4850|-12266|0
OTZ|Ralph Wien Memorial|Kotzebue|US|6688|-16260|1
OUA|Ouagadougou Thomas Sankara|Ouagadougou|BF|1235|-151|2
OUD|Oujda Angads|Oujda|MA|3479|-193|2|Oujda Airfield
OUE||Ouesso|CG|162|1604|0
OUH||Oudtshoorn|ZA|-3361|2219|0
OUI|Ouessant|Ushant|FR|4846|-506|0
OUL||Oulu|FI|6493|2535|2
OUZ|Tazadit|Zouérate|MR|2276|-1248|1
OVB|Novosibirsk Tolmachevo|Novosibirsk|RU|5502|8262|2
OVD|Asturias|Oviedo|ES|4356|-603|2
OVS||Sovetskiy|RU|6133|6360|1
OWB|Owensboro Daviess County|Owensboro|US|3774|-8717|1
OWD|Norwood Memorial|Norwood|US|4219|-7117|0
OXB|Osvaldo Vieira|Bissau|GW|1189|-1565|2
OXF|London Oxford|Kidlington|GB|5184|-132|0
OXR||Oxnard|US|3420|-11921|0
OYA||Goya|AR|-2911|-5922|0
OYE||Oyem|GA|154|1158|1
OYK||Oiapoque|BR|385|-5180|0
OYO||Tres Arroyos|AR|-3839|-6033|0
OYP|Saint-Georges-de-l'Oyapock|Saint-Georges|GF|390|-5180|0
OZC|Labo|Ozamiz|PH|818|12384|1
OZG||Zagora|MA|3027|-586|2
OZH|Zaporizhzhia|Zaporizhia|UA|4787|3531|0
OZP|Moron Air Base|Morón|ES|3717|-562|0
OZR|Cairns AAF (Fort Rucker) Air Field|Fort Rucker/Ozark|US|3128|-8571|0
OZZ||Ouarzazate|MA|3094|-691|2
PAB||Bilaspur|IN|2199|8211|1
PAC|Marcos A. Gelabert|Panama City|PA|897|-7956|1
PAD|Paderborn Lippstadt|Paderborn|DE|5161|862|2
PAE|Seattle Paine Field|Everett|US|4791|-12228|1
PAG||Pagadian|PH|783|12346|1
PAH|Barkley|Paducah|US|3706|-8877|1
PAL|German Olano Air Base|La Dorada|CO|548|-7466|0
PAM|Tyndall Air Force Base|Panama City|US|3007|-8558|0
PAN||Pattani|TH|679|10115|0
PAO||Palo Alto|US|3746|-12211|0
PAP|Toussaint Louverture|Port-au-Prince|HT|1858|-7229|2
PAQ|Warren "Bud" Woods Palmer|Palmer|US|6159|-14909|0
PAS|Paros National|Paros|GR|3702|2511|0
PAT|Jay Prakash Narayan|Patna|IN|2559|8509|1
PAV||Paulo Afonso|BR|-940|-3825|1
PAX||Port-de-Paix|HT|1993|-7285|0
PAZ|El Tajín National|Poza Rica|MX|2060|-9746|1
PBC|Hermanos Serdán|Puebla|MX|1916|-9837|2
PBD||Porbandar|IN|2165|6966|1
PBF||Pine Bluff|US|3417|-9194|0
PBG||Plattsburgh|US|4465|-7347|1
PBH||Paro|BT|2740|8942|2|paro gnam thang
PBJ|Tavie|Paama Island|VU|-1643|16824|0
PBL|General Bartolome Salom|Puerto Cabello|VE|1048|-6807|0
PBM|Johan Adolf Pengel|Paramaribo|SR|545|-5519|2|Zandery, Zanderij, JAP International Airport, JAPI Airport
PBN|Porto Amboim|Port Amboim|AO|-1072|1377|0
PBO||Paraburdoo|AU|-2317|11775|1
PBR||Puerto Barrios|GT|1573|-8858|1
PBU||Putao|MM|2733|9743|1
PBZ||Plettenberg Bay|ZA|-3409|2333|0
PCF||Potchefstroom|ZA|-2667|2708|0
PCL|Cap FAP David Abenzur Rengifo|Pucallpa|PE|-838|-7457|2
PCN|Picton Aerodrome|Picton|NZ|-4135|17396|0
PCP|Principe|São Tomé & Príncipe|ST|166|741|1
PCR|German Olano|Puerto Carreño|CO|618|-6749|1
PDA|Obando Cesar Gaviria Trujillo|Puerto Inírida|CO|385|-6791|1
PDB||Pedro Bay|US|5980|-15413|0
PDG|Minangkabau|Padang|ID|-79|10028|2
PDK|DeKalb Peachtree|Atlanta|US|3388|-8430|1
PDL|João Paulo II|Ponta Delgada|PT|3774|-2570|2
PDM|Capt. J. Montenegro|Pedasí|PA|753|-8004|0
PDO|Pendopo|Talang Gudang-Sumatra Island|ID|-329|10388|1
PDP|Capitan Corbeta CA Curbelo|Punta del Este|UY|-3486|-5509|1
PDS||Piedras Negras|MX|2863|-10054|1
PDT|Eastern Oregon|Pendleton|US|4570|-11884|1
PDU|Tydeo Larre Borges|Paysandú|UY|-3236|-5806|0
PDV||Plovdiv|BG|4207|2485|2
PDX||Portland|US|4559|-12260|2
PEC|Pelican Seaplane Base|Pelican|US|5796|-13624|0
PED||Pardubice|CZ|5002|1574|2
PEE||Perm|RU|5791|5602|2|Bolshoye Savino
PEG|Perugia San Francesco d'Assisi - Umbria|Perugia|IT|4310|1251|2
PEH|Comodoro Pedro Zanni|Pehuajó|AR|-3584|-6186|0
PEI|Matecaña|Pereira|CO|481|-7574|1
PEK|Beijing Capital|Beijing|CN|4008|11660|2|Peking
PEM|Padre Aldamiz|Puerto Maldonado|PE|-1261|-6923|1
PEN||Penang|MY|530|10028|2
PER||Perth|AU|-3194|11597|2
PES||Petrozavodsk|RU|6189|3415|1
PET|João Simões Lopes Neto|Pelotas|BR|-3172|-5233|1
PEU||Puerto Lempira|HN|1526|-8378|0
PEV|Pécs-Pogány|Pécs|HU|4599|1824|2|Pecs South Airport
PEW|Bacha Khan|Peshawar|PK|3399|7151|2
PEX||Pechora|RU|6512|5713|1
PEZ||Penza|RU|5311|4502|1
PFB|Lauro Kurtz|Passo Fundo|BR|-2824|-5233|1
PFO||Paphos|CY|3472|3249|2|Pafos, Mandria, Kouklia
PFQ|Parsabad-Moghan|Parsabad|IR|3960|4788|0
PFR||Ilebo|CD|-433|2059|0
PGA||Page|US|3692|-11145|1
PGD||Punta Gorda|US|2692|-8199|1
PGF|Perpignan-Rivesaltes (Llabanère)|Perpignan|FR|4274|287|1
PGH||Pantnagar|IN|2903|7947|1
PGK|Depati Amir|Pangkal Pinang|ID|-216|10614|1
PGM||Port Graham|US|5935|-15183|0
PGU|Persian Gulf|Khiyaroo|IR|2738|5274|1
PGV|Pitt-Greenville|Greenville|US|3564|-7738|1
PGX|Périgueux-Bassillac|Périgueux/Bassillac|FR|4520|82|0
PGZ||Ponta Grossa|BR|-2518|-5014|1
PHB|Parnaíba - Prefeito Doutor João Silva Filho|Parnaíba|BR|-289|-4173|1
PHC||Port Harcourt|NG|502|695|2
PHE||Port Hedland|AU|-2038|11863|2
PHF|Newport News Williamsburg|Newport News|US|3713|-7649|1
PHG|Port Harcourt City|Port Harcourt|NG|485|702|1
PHH||Pokhara|NP|2818|8401|2
PHL||Philadelphia|US|3987|-7524|2
PHO||Point Hope|US|6835|-16680|0
PHS||Phitsanulok|TH|1678|10028|1
PHW|Hendrik Van Eck|Phalaborwa|ZA|-2394|3116|1
PHX|Phoenix Sky Harbor|Phoenix|US|3344|-11201|2
PHY||Phetchabun|TH|1668|10119|1
PIA|General Wayne A. Downing Peoria|Peoria|US|4066|-8969|1
PIB|Hattiesburg Laurel|Hattiesburg|US|3147|-8934|1
PIE|St. Petersburg Clearwater|St. Petersburg|US|2791|-8269|2
PIH||Pocatello|US|4291|-11260|1
PIK|Glasgow Prestwick|Glasgow|GB|5550|-458|2
PIL|Don Carlos Miguel Gimenez|Pilar|PY|-2688|-5832|0
PIO|Captain Renán Elías Olivera|Pisco|PE|-1374|-7622|0
PIP||Pilot Point|US|5758|-15757|0
PIR||Pierre|US|4438|-10029|1
PIS|Poitiers-Biard|Poitiers/Biard|FR|4659|31|1
PIT||Pittsburgh|US|4049|-8023|2
PIU|PAF Captain Guillermo Concha Iberico|Piura|PE|-521|-8062|1
PIW||Pikwitonei|CA|5559|-9716|0
PIX|Pico|Pico Island|PT|3855|-2844|1
PIZ|Point Lay LRRS|Point Lay|US|6973|-16301|1
PJA||Pajala|SE|6724|2307|0
PJC|Dr. Augusto Roberto Fuster|Pedro Juan Caballero|PY|-2264|-5583|0
PJG||Panjgur|PK|2695|6413|0
PJM||Puerto Jimenez|CR|853|-8330|1
PKA||Napaskiak|US|6070|-16178|0
PKB|Mid Ohio Valley|Parkersburg|US|3935|-8144|1
PKC|Yelizovo|Petropavlovsk-Kamchatsky|RU|5317|15845|2
PKE||Parkes|AU|-3313|14824|1
PKG|Pulau Pangkor|Pangkor Island|MY|424|10055|0
PKN|Iskandar|Pangkalanbun|ID|-271|11167|0
PKP||Puka Puka|PF|-1481|-13881|0
PKR|Pokhara Domestic|Pokhara|NP|2820|8398|1
PKT|Port Keats|Wadeye|AU|-1425|12953|0
PKU|Sultan Syarif Kasim II|Pekanbaru|ID|46|10144|1
PKV|Princess Olga Pskov|Pskov|RU|5778|2839|1
PKW||Selebi Phikwe|BW|-2206|2783|0
PKX|Beijing Daxing|Beijing|CN|3950|11641|2
PKY|Tjilik Riwut|Palangkaraya|ID|-223|11394|1
PKZ||Pakse|LA|1513|10578|2
PLJ||Placencia|BZ|1654|-8836|1
PLL|Ponta Pelada|Manaus|BR|-315|-5999|0
PLM|Sultan Mahmud Badaruddin II|Palembang|ID|-290|10470|1
PLN||Pellston|US|4557|-8480|1
PLO||Port Lincoln|AU|-3461|13588|1
PLQ||Palanga|LT|5597|2109|2
PLS||Providenciales|TC|2177|-7227|2
PLU|Pampulha - Carlos Drummond de Andrade|Belo Horizonte|BR|-1985|-4395|0
PLV|Suprunovka|Poltava|UA|4957|3440|0
PLW|Mutiara - SIS Al-Jufrie|Palu|ID|-92|11991|1
PLX|Semei|Semey|KZ|5035|8023|2|Semipalatinsk Airport
PLZ|Chief Dawid Stuurman|Gqeberha|ZA|-3399|2562|2|H. F. Verwoerd Airport, Walmer Airport
PMA|Pemba|Chake Chake|TZ|-526|3981|0
PMC|El Tepual|Puerto Montt|CL|-4144|-7309|2
PMD||Palmdale|US|3463|-11808|0
PMF||Parma|IT|4483|1030|1
PMG||Ponta Porã|BR|-2255|-5570|1
PMI|Palma de Mallorca|Palma|ES|3955|274|2|Son Sant Joan Airport
PMK||Palm Island|AU|-1876|14658|0
PMO|Falcone-Borsellino|Palermo|IT|3818|1309|2|Palermo Airport, Punta Raisi Airport
PMQ|Perito Moreno Jalil Hamer|Perito Moreno|AR|-4654|-7098|1
PMR||Palmerston North|NZ|-4032|17562|1
PMS|Palmyra|Tadmur|SY|3456|3832|0
PMV|Del Caribe Santiago Mariño|Isla Margarita|VE|1091|-6397|2
PMW|Brigadeiro Lysias Rodrigues|Palmas|BR|-1029|-4836|1
PMY|El Tehuelche|Puerto Madryn|AR|-4276|-6510|1
PMZ||Palmar Sur|CR|895|-8347|0
PNA||Pamplona|ES|4277|-165|1
PNB||Porto Nacional|BR|-1072|-4840|0
PNC||Ponca City|US|3673|-9710|0
PND||Punta Gorda|BZ|1610|-8881|0
PNE|Northeast Philadelphia|Philadelphia|US|4008|-7501|0
PNH||Phnom Penh|KH|1155|10484|0
PNI|Pohnpei|Pohnpei Island|FM|699|15821|1
PNK|Supadio|Pontianak|ID|-15|10940|2
PNL||Pantelleria|IT|3682|1197|1
PNP|Girua|Popondetta|PG|-880|14831|1
PNQ||Pune|IN|1858|7392|2|Lohegaon Airport
PNR|Antonio Agostinho-Neto|Pointe Noire|CG|-482|1189|2
PNS||Pensacola|US|3047|-8719|2
PNT|Lieutenant Julio Gallardo|Puerto Natales|CL|-5167|-7253|1
PNV|Panevėžys Air Base|Panevėžys|LT|5573|2446|0
PNX|North Texas|Denison|US|3371|-9667|0
PNY|Pondicherry|Puducherry|IN|1197|7981|1
PNZ|Senador Nilo Coelho|Petrolina|BR|-936|-4057|1
POA|Porto Alegre-Salgado Filho|Porto Alegre|BR|-2999|-5117|2
POB|Pope Field|Fort Bragg|US|3517|-7901|0
POE|Polk Army Air Field|Fort Polk|US|3104|-9319|0
POG||Port Gentil|GA|-71|875|2
POI|Capitan Nicolas Rojas|Potosí|BO|-1954|-6572|0
POL||Pemba|MZ|-1299|4052|1
POM|Port Moresby Jacksons|Port Moresby|PG|-944|14722|2
POO|Poços de Caldas - Embaixador Walther Moreira Salles|Poços De Caldas|BR|-2184|-4657|0
POP|Gregorio Luperon|Puerto Plata|DO|1976|-7057|1
POR||Pori|FI|6146|2180|1
POS|Piarco|Port of Spain|TT|1060|-6134|2
POT||Ken Jones|JM|1820|-7653|0
POU|Dutchess County|Poughkeepsie|US|4163|-7388|0
POW|Portorož|Sečovlje|SI|4547|1362|0
POX|Pontoise-Cormeilles Aerodrome|Cormeilles-en-Vexin|FR|4910|204|0
POZ|Poznań-Ławica|Poznań|PL|5242|1682|2
PPB||Presidente Prudente|BR|-2218|-5142|1
PPE|Mar de Cortés|Puerto Peñasco|MX|3135|-11331|0
PPG||Pago Pago|AS|-1433|-17071|2
PPI||Port Pirie|AU|-3324|13799|0
PPK||Petropavl|KZ|5478|6919|2
PPN|Guillermo León Valencia|Popayán|CO|245|-7661|1
PPP|Proserpine Whitsunday Coast|Proserpine|AU|-2049|14855|1
PPQ||Paraparaumu|NZ|-4090|17499|0
PPS||Puerto Princesa|PH|974|11876|2
PPT|Fa'a'ā|Papeete|PF|-1755|-14961|2
PPV|Port Protection Seaplane Base|Port Protection|US|5633|-13361|0
PPW||Papa Westray|GB|5935|-290|0
PQC|Phú Quốc|Phu Quoc Island|VN|1017|10399|2
PQI||Presque Isle|US|4669|-6804|1
PQQ||Port Macquarie|AU|-3144|15286|1
PQS||Pilot Station|US|6196|-16294|0
PQT|Qeqertaq Heliport|Qeqertaq|GL|7000|-5130|0
PRA|General Urquiza|Parana|AR|-3179|-6048|1
PRB||Paso Robles|US|3567|-12063|0
PRC||Prescott|US|3465|-11242|1
PRG|Václav Havel|Prague|CZ|5010|1426|2
PRH||Phrae|TH|1813|10017|0
PRI||Praslin Island|SC|-432|5569|1
PRM||Portimão|PT|3715|-858|1
PRN|Priština Adem Jashari|Prishtina|XK|4257|2104|2|Pristina, Slatina Air Base
PRV|Přerov Air Base|Přerov|CZ|4943|1740|0
PRX|Cox Field|Paris|US|3364|-9545|0
PRY|Wonderboom|Pretoria|ZA|-2565|2822|0
PSA||Pisa|IT|4368|1039|2|Galileo Galilei Airport, San Giusto Airport
PSC|Tri Cities|Pasco|US|4626|-11912|1
PSD||Port Said|EG|3128|3224|2|El Gamil
PSE|Mercedita|Ponce|PR|1801|-6656|1
PSG|Petersburg James A Johnson|Petersburg|US|5680|-13295|1
PSI||Pasni|PK|2529|6335|0
PSJ|Kasiguncu|Poso-Celebes Island|ID|-141|12066|0
PSM||Portsmouth|US|4308|-7082|1
PSO|Antonio Nariño|Pasto|CO|140|-7729|1
PSP||Palm Springs|US|3383|-11651|2|Palm Springs Air Base
PSR|Abruzzo|Pescara|IT|4243|1418|2
PSS|Libertador Gral D Jose De San Martin|Posadas|AR|-2739|-5597|1
PSU|Pangsuma|Putussibau-Borneo Island|ID|83|11294|1
PSY|Port Stanley|Stanley|FK|-5169|-5778|0
PSZ|Capitán Av. Salvador Ogaya G. airport|Puerto Suárez|BO|-1898|-5782|1
PTA||Port Alsworth|US|6020|-15433|0
PTD|Port Alexander Seaplane Base|Port Alexander|US|5625|-13465|0
PTF||Malolo Lailai Island|FJ|-1778|17720|0
PTG||Polokwane|ZA|-2385|2946|2|AFB Pietersburg
PTH||Port Heiden|US|5696|-15863|1
PTJ||Portland|AU|-3832|14147|1
PTK|Oakland County|Pontiac|US|4267|-8342|0
PTM||Palmarito|VE|758|-7017|0
PTO|Juvenal Loureiro Cardoso|Pato Branco|BR|-2622|-5269|0
PTP|Maryse Condé|Pointe-à-Pitre|GP|1627|-6153|2|Le Raizet, Les Abymes
PTU||Platinum|US|5902|-16183|1
PTX||Pitalito|CO|186|-7609|0
PTY|Tocumen|Panama City|PA|907|-7938|2
PUB|Pueblo Memorial|Pueblo|US|3829|-10450|1
PUD||Puerto Deseado|AR|-4774|-6590|1
PUF|Pau Pyrénées|Pau/Pyrénées|FR|4338|-42|1
PUG||Port Augusta|AU|-3251|13772|1
PUJ||Punta Cana|DO|1857|-6836|2
PUQ|President Carlos Ibáñez|Punta Arenas|CL|-5300|-7085|2
PUS|Gimhae|Busan|KR|3518|12894|2|Kimhae, Pusan, Busan Airport
PUT|Sri Sathya Sai|Puttaparthi|IN|1415|7779|0
PUU|Tres De Mayo|Puerto Asís|CO|51|-7650|1
PUW|Pullman-Moscow|Pullman|US|4674|-11711|1
PUY||Pula|HR|4489|1392|2
PUZ||Puerto Cabezas|NI|1405|-8339|1
PVA|El Embrujo|Providencia|CO|1336|-8136|1
PVD|Rhode Island T. F. Green|Providence|US|4173|-7143|2
PVG|Shanghai Pudong|Shanghai|CN|3114|12180|2
PVH|Governador Jorge Teixeira de Oliveira|Porto Velho|BR|-871|-6390|2
PVK|Aktion National|Preveza|GR|3893|2077|1
PVO|Reales Tamarindos|Portoviejo|EC|-104|-8047|0
PVR||Puerto Vallarta|MX|2068|-10525|2
PVS|Provideniya Bay|Provideniya|RU|6438|-17324|0
PVU||Provo|US|4022|-11172|1
PWE||Pevek|RU|6978|17060|1
PWK|Chicago Executive|Chicago|US|4211|-8790|0
PWM|Portland International Jetport|Portland|US|4365|-7031|2
PWQ||Pavlodar|KZ|5219|7707|2|Pavlodar South
PWT|Bremerton National|Bremerton|US|4749|-12276|0
PWY|Ralph Wenz Field|Pinedale|US|4280|-10981|0
PXH|Prominent Hill|Mount Eba|AU|-2972|13552|0
PXM||Puerto Escondido|MX|1588|-9709|1
PXO|Porto Santo|Vila Baleira|PT|3307|-1635|1
PXR||Surin|TH|1487|10350|1
PXU||Pleiku|VN|1400|10802|1
PYH|Cacique Aramare|Puerto Ayacucho|VE|562|-6761|0
PYJ|Polyarny|Yakutia|RU|6640|11203|1
PYK|Payam|Karaj|IR|3578|5083|2
PYR|Andravida Air Base|Andravida|GR|3792|2129|0
PYT|Pedro Rabelo de Souza|Paracatu|BR|-1724|-4688|0
PZA||Paz de Ariporo|CO|588|-7189|0
PZB||Pietermaritzburg|ZA|-2965|3040|1
PZE|Penzance Heliport|Penzance|GB|5013|-551|0
PZH|Zhob|Fort Sandeman|PK|3136|6946|1
PZI|Panzhihua Bao'anying|Panzhihua|CN|2654|10180|1
PZO|General Manuel Carlos Piar|Guyana City|VE|829|-6276|2
PZS|Maquehue|Temuco|CL|-3877|-7264|0
PZU|Port Sudan New|Port Sudan|SD|1943|3723|2
PZY||Piešťany|SK|4863|1783|0
QBC||Bella Coola|CA|5239|-12660|1
QCU|Akunnaaq Heliport|Akunnaaq|GL|6874|-5234|0
QCY|RAF Coningsby|Lincoln|GB|5309|-17|0
QFG|Eqalugaarsuit Heliport|Eqalugaarsuit|GL|6062|-4591|0
QFI|Iginniarfik Heliport|Iginniarfik|GL|6815|-5317|0
QFN|Narsarmijit Heliport|Narsarmijit|GL|6000|-4466|0
QFX|Igaliku Heliport|Igaliku|GL|6099|-4543|0
QGQ|Attu Heliport|Attu|GL|6794|-5362|0
QGU||Gifu|JP|3539|13687|0
QHR|Harar Meda|Debre Zeyit|ET|872|3901|0
QJE|Kitsissuarsuit Heliport|Kitsissuarsuit|GL|6886|-5312|0
QJH|Qassimiut Heliport|Qassimiut|GL|6078|-4716|0
QJI|Ikamiut Heliport|Ikamiut|GL|6863|-5183|0
QMJ|Shahid Asiyaee|Masjed Soleyman|IR|3200|4927|0
QOQ|Saarloq Heliport|Saarloq|GL|6054|-4602|0
QOW|Sam Mbakwe International Cargo|Owerri|NG|543|721|1
QPG|Paya Lebar Air Base|Paya Lebar|SG|136|10391|0
QPW|Kangaatsiaq Heliport|Kangaatsiaq|GL|6831|-5346|0
QRA|Rand|Johannesburg|ZA|-2624|2815|0
QRM||Narromine|AU|-3221|14823|0
QRO|Querétaro Intercontinental|Querétaro|MX|2062|-10019|2
QRW||Warri|NG|560|582|1
QRY|Ikerassaarsuk Heliport|Ikerassaarsuk|GL|6814|-5344|0
QSF|Ain Arnat|Sétif|DZ|3618|533|1
QSR|Salerno Costa d'Amalfi|Salerno|IT|4062|1491|1
QSZ||Shache|CN|3825|7706|1
QUO|Akwa Ibom|Uyo|NG|487|809|1
QUV|Aappilattoq Heliport|Aappilattoq|GL|6015|-4429|0
QUW|Ammassivik Heliport|Ammassivik|GL|6060|-4538|0
RAB|Tokua|Kokopo|PG|-434|15238|1
RAE|Arar Domestic|Arar|SA|3091|4114|1
RAH|Rafha Domestic|Rafha|SA|2963|4349|1
RAI|Nelson Mandela|Praia|CV|1494|-2348|2|Santiago Island
RAJ||Rajkot|IN|2231|7078|0
RAK|Marrakesh Menara|Marrakesh|MA|3160|-804|2|Marakesh
RAL||Riverside|US|3395|-11744|0
RAM||Ramingining|AU|-1236|13490|0
RAO|Leite Lopes|Ribeirão Preto|BR|-2113|-4777|1
RAP||Rapid City|US|4405|-10306|1
RAR|Rarotonga|Avarua|CK|-2120|-15981|2
RAS|Sardar-e-Jangal|Rasht|IR|3732|4962|1
RAZ||Rawalakot|PK|3385|7380|0
RBA|Rabat-Salé|Rabat|MA|3405|-675|2
RBB||Borba|BR|-441|-5960|0
RBE||Ratanakiri|KH|1373|10699|0
RBL||Red Bluff|US|4015|-12225|0
RBQ||Rurrenabaque|BO|-1443|-6750|0
RBR|Rio Branco-Plácido de Castro|Rio Branco|BR|-987|-6789|2
RBV||Ramata|SB|-817|15764|0
RBY||Ruby|US|6473|-15547|1
RBZ|Shahrisabz Southwest|Shahrisabz|UZ|3903|6678|0
RCA|Ellsworth Air Force Base|Rapid City|US|4415|-10310|0
RCB||Richards Bay|ZA|-2874|3209|1
RCE||Roche Harbor|US|4861|-12314|0
RCH|Almirante Padilla|Riohacha|CO|1153|-7293|1
RCM||Richmond|AU|-2070|14312|0
RCO|Rochefort-Saint-Agnant (BA 721)|Rochefort/Saint-Agnant|FR|4589|-98|0
RCQ||Reconquista|AR|-2921|-5968|0
RCU|Area De Material|Rio Cuarto|AR|-3309|-6426|0
RDD||Redding|US|4051|-12229|1
RDG||Reading|US|4038|-7597|0
RDL|Bardawil|El Hassana|EG|3041|3316|0
RDM|Roberts Field|Redmond|US|4425|-12115|1
RDO|Warsaw Radom|Radom|PL|5139|2121|1
RDP|Kazi Nazrul Islam|Durgapur|IN|2362|8724|1
RDR|Grand Forks Air Force Base|Grand Forks|US|4796|-9740|0
RDS|Rincon De Los Sauces|Rincon de los Sauces|AR|-3739|-6890|0
RDU|Raleigh-Durham|Raleigh|US|3588|-7879|2
RDV||Red Devil|US|6179|-15735|0
RDZ|Rodez-Aveyron|Rodez/Marcillac|FR|4441|248|1
REA||Reao|PF|-1847|-13644|0
REC|Recife/Guararapes - Gilberto Freyre|Recife|BR|-813|-3492|2|Ibura
REG||Reggio Calabria|IT|3807|1565|1
REL|Almirante Marco Andres Zar|Rawson|AR|-4321|-6527|1
REN|Orenburg Central|Orenburg|RU|5179|5546|1
RER||Retalhuleu|GT|1452|-9170|1
RES||Resistencia|AR|-2745|-5906|2
RET||Røst|NO|6753|1210|0
REU||Reus|ES|4115|117|2
REW||Rewa|IN|2450|8122|1
REX|General Lucio Blanco|Reynosa|MX|2601|-9823|1
RFD|Chicago Rockford|Rockford|US|4220|-8910|1
RFP|Raiatea|Uturoa|PF|-1672|-15147|1
RGA|Gobernador Ramón Trejo Noel|Rio Grande|AR|-5378|-6775|1
RGI||Rangiroa|PF|-1495|-14766|1
RGK||Gorno-Altaysk|RU|5197|8584|0
RGL|Piloto Civil Norberto Fernández|Rio Gallegos|AR|-5161|-6931|2
RGN||Yangon|MM|1691|9613|2|Rangoon
RGO|Orang (Chongjin)|Chongjin|KP|4143|12965|1
RGS||Burgos|ES|4236|-362|0
RGT|Japura|Rengat-Sumatra Island|ID|-35|10233|0
RHD|Termas de Río Hondo international|Termas de Río Hondo|AR|-2750|-6494|1
RHI|Rhinelander Oneida County|Rhinelander|US|4563|-8947|1
RHO||Rhodes|GR|3641|2809|2
RHT|Alxa Right Banner Badanjilin|Badanjilin|CN|3922|10155|0
RIA||Santa Maria|BR|-2971|-5369|1
RIB|Capitán Av. Selin Zeitun Lopez|Riberalta|BO|-1101|-6608|1
RIC||Richmond|US|3751|-7732|2
RIH|Scarlett Martinez|Río Hato|PA|838|-8013|0
RIJ|Juan Simons Vela|Rioja|PE|-607|-7716|0
RIL|Garfield County|Rifle|US|3953|-10773|0
RIS||Rishiri|JP|4524|14119|1
RIV|March Air Reserve Base|Riverside|US|3388|-11726|0
RIW|Central Wyoming|Riverton|US|4306|-10846|1
RIX||Riga|LV|5692|2397|2
RIY|Riyan|Mukalla|YE|1466|4938|2
RIZ|Rizhao Shanzihe|Rizhao|CN|3541|11932|1
RJA||Rajahmundry|IN|1711|8181|1
RJH|Shah Makhdum|Rajshahi|BD|2444|8862|1
RJK||Rijeka|HR|4522|1457|2|Reka, Rika, Fiume
RJL|Logroño-Agoncillo|Logroño|ES|4246|-232|1
RJM|Marinda|Waisai|ID|-42|13077|0
RJN||Rafsanjan|IR|3030|5605|1
RKD|Knox County|Rockland|US|4406|-6910|1
RKE|Copenhagen Roskilde|Roskilde|DK|5559|1213|1
RKI|Mentawai|Sipura Island|ID|-210|9970|0
RKS|Southwest Wyoming|Rock Springs|US|4159|-10907|1
RKT||Ras Al Khaimah|AE|2561|5594|2
RKV|Reykjavík Domestic|Reykjavík|IS|6413|-2194|1
RKZ|Xigaze Peace|Xigazê|CN|2935|8930|2
RLG|Rostock-Laage|Rostock|DE|5392|1228|1
RLK|Bayannur Tianjitai|Bayannur|CN|4093|10774|1
RMA||Roma|AU|-2655|14877|1
RME|Griffiss|Rome|US|4323|-7541|0
RMF||Marsa Alam|EG|2556|3459|2|marsa alam airport
RMG|Richard B Russell|Rome|US|3435|-8516|0
RMI|Federico Fellini|Rimini|IT|4402|1261|2|Rimini Miramare Airport
RMK||Renmark|AU|-3420|14067|0
RML|Colombo Ratmalana|Colombo|LK|682|7989|2
RMO||Chişinău|MD|4693|2893|2
RMP||Rampart|US|6551|-15014|0
RMQ||Taichung|TW|2426|12062|2
RMS|Ramstein Air Base|Ramstein-Miesenbach|DE|4944|760|0
RMT|Rimatara|Rimatara Island|PF|-2264|-15281|0
RMU|Region of Murcia|Murcia|ES|3780|-112|2
RMZ|Tobolsk Remezov|Tobolsk|RU|5806|6835|1
RNB||Ronneby|SE|5627|1526|1
RND|Randolph Air Force Base|Universal City|US|2953|-9828|0
RNE|Roanne-Renaison|Roanne|FR|4605|400|0
RNH||New Richmond|US|4515|-9254|0
RNI||Corn Island|NI|1217|-8306|0
RNJ||Yoron|JP|2704|12840|1
RNL|Rennell/Tingoa|Rennell Island|SB|-1155|16006|0
RNN|Bornholm|Rønne|DK|5506|1476|1
RNO|Reno Tahoe|Reno|US|3950|-11977|2
RNP||Rongelap Island|MH|1116|16689|0
RNS|Rennes-Saint-Jacques|Rennes|FR|4807|-173|1
ROA|Roanoke-Blacksburg|Roanoke|US|3733|-7998|1
ROB|Roberts|Monrovia|LR|623|-1036|2
ROC|Frederick Douglass Greater Rochester|Rochester|US|4312|-7767|2
ROD||Robertson|ZA|-3381|1990|0
ROI||Roi Et|TH|1612|10377|1
ROK||Rockhampton|AU|-2338|15048|1
ROO|Maestro Marinho Franco|Rondonópolis|BR|-1658|-5472|1
ROP|Rota|Rota Island|MP|1417|14524|2
ROR|Roman Tmetuchl|Babelthuap Island|PW|737|13454|2|Babelthuap Airport
ROS|Rosario Islas Malvinas|Rosario|AR|-3290|-6078|2|Fisherton Airport
ROT||Rotorua|NZ|-3811|17632|1
ROV|Platov|Rostov-on-Don|RU|4749|3992|0
ROW|Roswell Air Center|Roswell|US|3330|-10453|1
ROZ|Rota Naval Station|Rota|ES|3665|-635|0
RPM|Ngukurr|Roper River|AU|-1472|13475|0
RPN||Rosh Pina|IL|3298|3557|0
RPR|Swami Vivekananda|Raipur|IN|2118|8174|1
RQA|Ruoqiang Loulan|Ruoqiang Town|CN|3897|8801|1
RQW|Qayyarah West|Qayyarah|IQ|3577|4313|0
RQY|Rashtrakavi Kuvempu|Shimoga|IN|1386|7562|0
RRE||Marree|AU|-2966|13807|0
RRG|Sir Charles Gaetan Duval|Port Mathurin|MU|-1976|6336|1
RRJ|Jacarepaguá - Roberto Marinho|Rio de Janeiro|BR|-2299|-4337|0
RRK||Rourkela|IN|2226|8482|0
RRR||Raroia|PF|-1605|-14248|0
RRS||Røros|NO|6258|1134|1
RSA||Santa Rosa|AR|-3659|-6428|1
RSD||Rock Sound|BS|2489|-7618|1
RSH||Russian Mission|US|6178|-16132|0
RSI|Red Sea|Hanak|SA|2563|3709|2
RSJ|Rosario Seaplane Base|Rosario|US|4865|-12287|0
RSL||Russell|US|3887|-9881|0
RST||Rochester|US|4391|-9250|1
RSU||Yeosu|KR|3484|12762|1
RSW|Southwest Florida|Fort Myers|US|2653|-8175|2
RTA||Rotuma|FJ|-1248|17707|0
RTB|Juan Manuel Gálvez|Roatán|HN|1632|-8652|2|Roatan International
RTC||Ratnagiri|IN|1701|7333|0
RTE|Campo de Marte|São Paulo|BR|-2351|-4664|0
RTG|Frans Sales Lega|Satar Tacik|ID|-860|12048|0
RTI|David Constantijn Saudale|Ba'a - Rote Island|ID|-1077|12308|0
RTM|Rotterdam The Hague|Rotterdam|NL|5196|444|2|Vliegveld Zestienhoven
RUA||Arua|UG|305|3091|1
RUG|Rugao Air Base|Rugao|CN|3226|12050|0
RUH|King Khalid|Riyadh|SA|2496|4670|2
RUI|Sierra Blanca|Alto|US|3346|-10554|0
RUL|Maavaarulaa|Maavaarulu|MV|34|7351|0
RUN|Roland Garros|Sainte-Marie|RE|-2089|5552|2|Gillot Airport
RUR||Rurutu|PF|-2243|-15136|1
RUS||Marau|SB|-986|16082|0
RUT|Rutland - Southern Vermont|Rutland|US|4353|-7295|1
RUV||Rubelsanto|GT|1599|-9045|0
RVE|Los Colonizadores|Saravena|CO|695|-7186|0
RVK||Rørvik|NO|6484|1115|1
RVN||Rovaniemi|FI|6656|2583|2
RVS|Tulsa Riverside|Tulsa|US|3604|-9598|0
RVV||Raivavae|PF|-2389|-14766|0
RVY|Pres. Gral. Óscar D. Gestido Binational|Rivera/Santana do Livramento|UY|-3097|-5548|1
RWF||Redwood Falls|US|4455|-9508|0
RWI|Rocky Mount Wilson|Rocky Mount|US|3586|-7789|0
RWL||Rawlins|US|4181|-10720|0
RWN||Rivne|UA|5061|2614|0
RXS||Roxas|PH|1160|12275|1
RYB|Staroselye|Rybinsk|RU|5810|3893|0
RYK|Shaikh Zaid|Rahim Yar Khan|PK|2838|7028|1
RYN|Royan-Médis|Royan/Médis|FR|4563|-97|0
RYO||28 de Noviembre|AR|-5160|-7222|0
RZA|Santa Cruz|Puerto Santa Cruz|AR|-5002|-6858|0
RZE|Rzeszów-Jasionka|Rzeszów|PL|5011|2202|2
RZR||Ramsar|IR|3691|5069|1
RZV|Rize-Artvin|Rize|TR|4118|4085|1
SAB|Juancho E. Yrausquin|Zion's Hill|BQ|1765|-6322|1
SAC|Sacramento Executive|Sacramento|US|3851|-12149|0
SAE|Saattut Heliport|Saattut|GL|7081|-5163|0
SAF||Santa Fe|US|3562|-10609|1
SAG||Shirdi|IN|1969|7437|2|Ahmednagar, Saibaba
SAH||Sanaa|YE|1548|4422|2
SAI|Siem Reap-Angkor|Siem Reap|KH|1337|10422|2
SAL|El Salvador|San Salvador|SV|1344|-8906|2
SAN||San Diego|US|3273|-11719|2|Lindbergh Field
SAP|Ramón Villeda Morales|San Pedro Sula|HN|1545|-8792|2
SAQ|San Andros|Andros Island|BS|2505|-7805|1
SAT||San Antonio|US|2953|-9847|2
SAV|Savannah Hilton Head|Savannah|US|3213|-8120|2
SAW|Istanbul Sabiha Gökçen|Istanbul|TR|4090|2931|2
SBA||Santa Barbara|US|3443|-11984|1
SBD||San Bernardino|US|3410|-11724|2|Norton AFB, San Bernardino Air Depot
SBH|St. Jean|Gustavia|BL|1790|-6284|1
SBK|Saint-Brieuc-Armor|Trémuson|FR|4854|-285|0
SBL|Santa Ana Del Yacuma|Santa Ana|BO|-1376|-6544|0
SBN||South Bend|US|4171|-8632|1
SBP|San Luis County|San Luis Obispo|US|3524|-12064|1
SBR||Saibai Island|AU|-938|14262|0
SBT||Sabetta|RU|7122|7205|1
SBU||Springbok|ZA|-2969|1794|0
SBW||Sibu|MY|226|11199|1
SBY|Salisbury Ocean City Wicomico|Salisbury|US|3834|-7551|1
SBZ||Sibiu|RO|4579|2409|2
SCC||Deadhorse|US|7019|-14846|1
SCE||State College|US|4085|-7785|1
SCH|Schenectady County|Schenectady|US|4285|-7393|0
SCI|Paramillo|San Cristóbal|VE|780|-7220|0
SCK|Stockton Metropolitan|Stockton|US|3789|-12124|1
SCL|Comodoro Arturo Merino Benítez|Santiago|CL|-3339|-7079|2
SCM||Scammon Bay|US|6184|-16558|0
SCN||Saarbrücken|DE|4921|711|1
SCO||Aktau|KZ|4386|5109|2|Akshukyr
SCQ|Santiago-Rosalía de Castro|Santiago de Compostela|ES|4290|-842|2
SCR|Scandinavian Mountains|Malung-Sälen|SE|6117|1283|2|Trysil
SCT|Socotra|Mori|YE|1263|5391|1
SCU|Antonio Maceo|Santiago|CU|1997|-7584|2
SCV|Suceava Ștefan cel Mare|Suceava|RO|4769|2635|2
SCW||Syktyvkar|RU|6165|5085|1
SCY|San Cristóbal|Puerto Baquerizo Moreno|EC|-91|-8962|0
SCZ||Santa Cruz/Graciosa Bay/Luova|SB|-1072|16579|0
SDB|Langebaanweg Air Force Base|Langebaanweg|ZA|-3297|1816|0
SDD|Lubango Mukanka|Lubango|AO|-1492|1358|1
SDE|Vicecomodoro Angel D. La Paz Aragonés|Santiago del Estero|AR|-2777|-6431|1
SDF|Louisville Muhammad Ali|Louisville|US|3817|-8574|2|Louisville International, Standiford Field
SDG||Sanandaj|IR|3525|4701|1
SDJ||Sendai|JP|3814|14092|2
SDK||Sandakan|MY|590|11806|1
SDL|Sundsvall-Härnösand|Sundsvall|SE|6253|1744|1
SDM|Brown Field|San Diego|US|3257|-11698|0
SDN||Sandane|NO|6183|611|0
SDP||Sand Point|US|5531|-16052|1
SDQ|Las Américas|Santo Domingo|DO|1843|-6967|2
SDR|Seve Ballesteros-Santander|Santander|ES|4343|-382|1
SDS||Sado|JP|3806|13841|1
SDT|Saidu Sharif|Saidu|PK|3481|7235|0
SDU|Santos Dumont|Rio de Janeiro|BR|-2291|-4316|2
SDW|Sindhudurg|Chipi|IN|1600|7353|1
SDY|Sidney - Richland|Sidney|US|4771|-10419|1
SEA|Seattle-Tacoma|Seattle|US|4745|-12231|2|Sea-Tac Airport, SeaTac Airport
SEB||Sabha|LY|2699|1447|1
SEK||Srednekolymsk|RU|6748|15374|1
SEN|London Southend|Southend-on-Sea|GB|5157|69|1
SES||Svetlogorsk|RU|6684|8840|0
SET|Santa Magalhães|Serra Talhada|BR|-806|-3833|0
SEU||Seronera|TZ|-246|3482|0
SEZ|Seychelles|Victoria|SC|-467|5552|2|Point La Rue, Point Larue
SFA|Sfax Thyna|Sfax|TN|3472|1069|1
SFB|Orlando Sanford|Orlando|US|2877|-8123|2
SFC||St-François|GP|1626|-6126|0
SFD|San Fernando de Apure Las Flecheras National|San Fernando de Apure|VE|788|-6744|0
SFE||San Fernando|PH|1660|12030|0
SFF|Felts Field|Spokane|US|4768|-11732|0
SFG|Grand Case-l'Espérance|Grand Case|MF|1810|-6305|1
SFJ||Kangerlussuaq|GL|6701|-5072|1
SFL||São Filipe|CV|1489|-2448|0
SFN|Sauce Viejo|Santa Fe|AR|-3171|-6081|1
SFO||San Francisco|US|3762|-12237|2
SFS|Subic Bay|Olongapo|PH|1479|12027|2
SFT||Skellefteå|SE|6462|2108|1
SGC||Surgut|RU|6134|7341|2
SGD||Sønderborg|DK|5496|979|1
SGE|Siegerland|Burbach|DE|5071|808|0
SGF|Springfield Branson National|Springfield|US|3725|-9339|1
SGG|Sermiligaaq Heliport|Sermiligaaq|GL|6591|-3638|0
SGH|Springfield-Beckley|Springfield|US|3984|-8384|0
SGI|Mushaf Air Base|Sargodha|PK|3205|7267|0
SGL|Danilo Atienza Air Base|Cavite|PH|1450|12090|0
SGN|Tan Son Nhat|Ho Chi Minh City|VN|1082|10665|2|Tansonnhat, Saigon, Tan Son Nhut Air Base
SGO||St George|AU|-2805|14860|0
SGR|Sugar Land|Houston|US|2962|-9566|0
SGU||St George|US|3704|-11351|1
SGY||Skagway|US|5946|-13532|0
SGZ||Songkhla|TH|719|10061|0
SHA|Shanghai Hongqiao|Shanghai|CN|3120|12133|2
SHB||Nakashibetsu|JP|4358|14496|1
SHC||Shire Inda Selassie|ET|1408|3827|0
SHD|Shenandoah Valley|Harrisonburg|US|3826|-7890|1
SHE|Shenyang Taoxian|Shenyang|CN|4164|12348|2
SHF|Shihezi Huayuan|Shihezi|CN|4424|8589|0
SHG||Shungnak|US|6689|-15716|0
SHH||Shishmaref|US|6625|-16609|0
SHI|Shimojishima|Miyakojima|JP|2483|12514|1
SHJ||Sharjah|AE|2533|5552|2
SHL||Shillong|IN|2570|9198|1
SHM|Nanki Shirahama|Shirahama|JP|3366|13536|1
SHO|King Mswati III|Mpaka|SZ|-2636|3172|2
SHR|Sheridan County|Sheridan|US|4477|-10698|1
SHS|Jingzhou Shashi|Jingzhou|CN|3029|11245|1
SHT||Shepparton|AU|-3643|14539|0
SHV||Shreveport|US|3244|-9383|1
SHW|Sharurah Domestic|Sharurah|SA|1747|4712|1
SHY||Shinyanga|TZ|-361|3350|0
SIA|Xi'an Xiguan|Xi'an|CN|3438|10912|0
SID|Amílcar Cabral|Sal|CV|1674|-2295|2|Sal Island
SIF||Simara|NP|2716|8498|0
SIG|Fernando Luis Ribas Dominicci|San Juan|PR|1846|-6610|1
SIH||Silgadi Doti|NP|2926|8094|0
SIJ||Siglufjörður|IS|6614|-1891|0
SIN|Singapore Changi|Singapore|SG|135|10399|2|RAF Changi
SIO||Smithton|AU|-4083|14508|0
SIP||Simferopol|UA|4505|3398|0
SIR||Sion|CH|4622|733|0
SIS||Sishen|ZA|-2765|2300|1
SIT|Sitka Rocky Gutierrez|Sitka|US|5705|-13536|1
SJC|Mineta San Jose|San Jose|US|3736|-12193|2
SJD|Los Cabos|San José del Cabo|MX|2315|-10972|2
SJE|Jorge E. Gonzalez Torres|San José Del Guaviare|CO|258|-7264|1
SJI||San Jose|PH|1236|12105|1
SJJ||Sarajevo|BA|4382|1833|2
SJK|Professor Urbano Ernesto Stumpf|São José Dos Campos|BR|-2323|-4586|1
SJL||São Gabriel da Cachoeira|BR|-15|-6699|1
SJO|Juan Santamaría|San José|CR|999|-8421|2
SJP|Prof. Eribelto Manoel Reino State|São José do Rio Preto|BR|-2082|-4941|1
SJT|San Angelo Regional Mathis Field|San Angelo|US|3136|-10050|1
SJU|Luis Munoz Marin|San Juan|PR|1844|-6600|2|Isla Verde
SJW|Shijiazhuang Zhengding|Shijiazhuang|CN|3828|11470|2|Daguocun
SJX||Sartaneja|BZ|1836|-8813|0
SJY|Seinäjoki|Seinäjoki / Ilmajoki|FI|6269|2283|0
SJZ|São Jorge|Velas|PT|3867|-2818|1
SKA|Fairchild Air Force Base|Spokane|US|4762|-11766|0
SKB|Robert L. Bradshaw|Basseterre|KN|1731|-6272|2
SKD||Samarkand|UZ|3970|6698|2
SKF|Lackland Air Force Base|San Antonio|US|2938|-9858|0
SKG|Thessaloniki Macedonia|Thessaloniki|GR|4052|2297|2
SKH||Surkhet|NP|2859|8164|0
SKK||Shaktoolik|US|6437|-16122|0
SKN|Stokmarknes|Hadsel|NO|6858|1503|1
SKO|Sadiq Abubakar III|Sokoto|NG|1292|521|2
SKP||Skopje|MK|4196|2162|2|Petrovec
SKS|Skrydstrup Air Base|Vojens|DK|5522|927|0
SKT||Sialkot|PK|3254|7436|2
SKU|Skiros|Skiros Island|GR|3897|2449|0
SKV||Saint Catherine|EG|2868|3406|0
SKX||Saransk|RU|5413|4521|2
SKZ|Begum Nusrat Bhutto|Sukkur|PK|2772|6879|1
SLA|Martín Miguel de Güemes|Salta|AR|-2486|-6549|2
SLC||Salt Lake City|US|4079|-11198|2
SLD||Sliač|SK|4864|1913|1
SLE|Salem-Willamette Valley|Salem|US|4491|-12300|1
SLH||Sola|VU|-1385|16754|0
SLI||Solwesi|ZM|-1217|2637|0
SLK|Adirondack|Saranac Lake|US|4439|-7420|1
SLL||Salalah|OM|1704|5409|2
SLM||Salamanca|ES|4095|-550|1
SLN||Salina|US|3879|-9765|1
SLP|Ponciano Arriaga|San Luis Potosí|MX|2226|-10094|1
SLQ||Sleetmute|US|6170|-15717|0
SLU|George F. L. Charles|Castries|LC|1402|-6099|1
SLW|Plan de Guadalupe|Saltillo|MX|2554|-10093|1
SLX||Salt Cay|TC|2133|-7120|0
SLY||Salekhard|RU|6659|6661|1
SLZ|Marechal Cunha Machado|São Luís|BR|-259|-4424|2
SMA|Santa Maria|Vila do Porto|PT|3697|-2517|1
SME|Lake Cumberland|Somerset|US|3705|-8462|0
SMF||Sacramento|US|3870|-12159|2
SMI|Samos|Samos Island|GR|3769|2691|1
SMK||St Michael|US|6349|-16211|0
SML||Stella Maris|BS|2358|-7527|1
SMN|Lemhi County|Salmon|US|4512|-11388|1
SMO||Santa Monica|US|3402|-11845|0
SMQ|Sampit (H.Asan)|Sampit|ID|-250|11297|0
SMR|Simón Bolívar|Santa Marta|CO|1112|-7423|1
SMS|Sainte Marie|Vohilava|MG|-1709|4982|1
SMT|Adolino Bedin|Sorriso|BR|-1248|-5567|0
SMV|Engadin|Samedan|CH|4653|988|0
SMW||Smara|EH|2673|-1168|1
SMX|Santa Maria Public|Santa Maria|US|3490|-12046|1
SNA|John Wayne Orange County|Santa Ana|US|3368|-11787|2|Disney, Disneyland
SNB|Snake Bay|Milikapiti|AU|-1142|13065|1
SNC|General Ulpiano Paez|Salinas/La Libertad|EC|-221|-8099|2
SNE||Preguiça|CV|1659|-2428|1
SNF|Sub Teniente Nestor Arias|San Felipe|VE|1028|-6876|0
SNI|Greenville/Sinoe|Greenville|LR|503|-906|0
SNJ|San Julián Air Base|Sandino|CU|2210|-8416|0
SNN||Shannon|IE|5270|-892|2
SNO||Sakon Nakhon|TH|1720|10412|1
SNP||St Paul Island|US|5717|-17022|1
SNR|Saint-Nazaire-Montoir|Saint-Nazaire/Montoir|FR|4731|-215|0
SNS||Salinas|US|3666|-12161|0
SNU|Abel Santamaria|Santa Clara|CU|2249|-7994|2
SNV||Santa Elena de Uairén|VE|455|-6115|1
SNW||Thandwe|MM|1846|9430|1
SNX||Semnan|IR|3559|5350|0
SNY||Sidney|US|4110|-10299|0
SNZ|Santa Cruz Air Force Base|Rio de Janeiro|BR|-2293|-4372|0
SOB|Hévíz-Balaton|Sármellék|HU|4669|1716|1
SOC|Adisoemarmo|Surakarta|ID|-752|11076|2|Adi Soemarmo, Adi Sumarmo
SOD||Sorocaba|BR|-2348|-4749|0
SOF||Sofia|BG|4270|2342|2|Vrazhdebna Air Base
SOG||Sogndal|NO|6116|714|0
SOJ||Sørkjosen|NO|6979|2096|1
SOM|San Tomé|El Tigre|VE|895|-6415|1
SON|Santo Pekoa|Luganville|VU|-1551|16722|1
SOO||Söderhamn|SE|6126|1710|0
SOQ|Domine Eduard Osok|Sorong|ID|-89|13129|1
SOT||Sodankyla|FI|6739|2662|0
SOU||Southampton|GB|5095|-136|1
SOV||Seldovia|US|5944|-15171|0
SOW||Show Low|US|3426|-11001|1
SOY||Stronsay|GB|5916|-264|0
SOZ|Solenzara (BA 126) Air Base|Solenzara|FR|4192|941|0
SPB|Charlotte Amalie Harbor Seaplane Base|Charlotte Amalie|VI|1834|-6494|0
SPC|La Palma|Sta Cruz de la Palma|ES|2863|-1776|1
SPD||Saidpur|BD|2576|8891|1
SPI|Abraham Lincoln Capital|Springfield|US|3984|-8968|1
SPM|Spangdahlem Air Base|Trier|DE|4998|670|0
SPN|Saipan|I Fadang|MP|1512|14573|1
SPP||Menongue|AO|-1466|1772|1
SPR|John Greif II|San Pedro|BZ|1791|-8797|1
SPS||Wichita Falls|US|3399|-9849|1
SPU|Split Saint Jerome|Split|HR|4354|1630|2
SPX|Sphinx|Cairo|EG|3011|3090|2
SPY||San Pedro|CI|475|-666|1
SQD|Shangrao Sanqingshan|Shangrao|CN|2838|11796|1
SQG|Tebelian|Sintang|ID|-5|11146|1
SQJ|Sanming Shaxian|Sanming|CN|2643|11783|1
SQL|San Carlos|San Mateo|US|3751|-12225|1
SQO||Storuman|SE|6496|1770|0
SQQ||Šiauliai|LT|5589|2340|0
SQW||Skive|DK|5655|917|0
SRA|Luis Alberto Lehr|Santa Rosa|BR|-2791|-5452|0
SRE|Alcantarí|Sucre|BO|-1925|-6515|2|Yamparaez
SRG|Jenderal Ahmad Yani|Semarang|ID|-697|11037|2
SRK|Siorapaluk Heliport|Siorapaluk|GL|7779|-7064|0
SRL|Palo Verde|Mulegé|MX|2709|-11210|0
SRP|Stord|Leirvik|NO|5979|534|1
SRQ|Sarasota Bradenton|Sarasota|US|2739|-8255|2
SRT||Soroti|UG|173|3362|1
SRV|Stony River 2|Stony River|US|6179|-15659|0
SRX||Sirt|LY|3106|1660|0
SRY|Sari Dasht-e Naz|Sari|IR|3664|5319|1
SRZ|El Trompillo|Santa Cruz|BO|-1781|-6317|1
SSA|Deputado Luiz Eduardo Magalhães|Salvador|BR|-1291|-3832|2|Dois de Julho
SSB|Christiansted Harbor Seaplane Base|Christiansted|VI|1775|-6471|0
SSC|Shaw Air Force Base|Sumter|US|3397|-8047|0
SSE||Solapur|IN|1763|7593|0
SSF|Stinson|San Antonio|US|2934|-9847|0
SSG||Malabo|GQ|376|871|2|Fernando Poo
SSH||Sharm El Sheikh|EG|2798|3439|2
SSI||St Simons Island|US|3115|-8139|0
SSJ|Sandnessjøen|Alstahaug|NO|6596|1247|1
SSN|Seoul Air Base (K-16)|Seoul|KR|3744|12711|0
SSR|Sara|Pentecost Island|VU|-1547|16815|0
SST||Santa Teresita|AR|-3654|-5672|1
SSW|Stuart Island Airpark|Friday Harbor|US|4867|-12318|0
SSY||Mbanza Congo|AO|-627|1425|1
SSZ|Santos Nero Moura Air Base / Guarujá|Santos|BR|-2393|-4630|0
STA|Stauning Vestjylland|Skjern|DK|5599|835|0
STB|Miguel Urdaneta Fernández|San Carlos del Zulia|VE|897|-7194|0
STC||Saint Cloud|US|4555|-9406|1
STD|Mayor Buenaventura Vivas|Santo Domingo|VE|757|-7204|1
STG||St George|US|5658|-16966|1
STI|Cibao|Santiago|DO|1940|-7060|2
STJ|Rosecrans Memorial|St Joseph|US|3977|-9491|0
STL|St. Louis Lambert|St Louis|US|3875|-9037|2
STM|Santarém - Maestro Wilson Fonseca|Santarém|BR|-242|-5479|1
STN|London Stansted|London|GB|5188|24|2
STP|Saint Paul Downtown Holman Field|Saint Paul|US|4493|-9306|0
STR||Stuttgart|DE|4869|922|2
STS|Charles M. Schulz Sonoma County|Santa Rosa|US|3851|-12281|1
STT|Cyril E. King|Charlotte Amalie|VI|1834|-6497|2|Harry S. Truman Airport
STV||Surat|IN|2112|7274|2
STW|Stavropol Shpakovskoye|Stavropol|RU|4511|4211|1
STX|Henry E. Rohlsen|Christiansted|VI|1770|-6480|1
STY|Nueva Hesperides|Salto|UY|-3144|-5799|0
SUB|Juanda|Surabaya|ID|-738|11279|2|Sedati, Sidoarjo
SUF|Lamezia Terme Sant'Eufemia|Lamezia Terme|IT|3891|1625|2
SUG||Surigao|PH|976|12548|1
SUI|Vladislav Ardzinba Sukhum|Sukhumi|GE|4286|4113|2|Babushara Airport, Sukhumi Dranda, Sukhumi Babushara
SUJ||Satu Mare|RO|4770|2289|1
SUK|Sakkyryr|Batagay-Alyta|RU|6779|13039|0
SUL||Sui|PK|2865|6918|0
SUN|Friedman Memorial|Hailey|US|4350|-11430|1
SUR||Summer Beaver|CA|5271|-8854|0
SUS|Spirit of St Louis|St Louis|US|3866|-9065|0
SUU|Travis Air Force Base|Fairfield|US|3826|-12193|0
SUV|Nausori|Suva|FJ|-1804|17856|2
SUX|Sioux Gateway|Sioux City|US|4240|-9638|1
SUY||Suntar|RU|6219|11764|0
SVA||Savoonga|US|6369|-17049|1
SVB||Sambava|MG|-1428|5017|1
SVC|Grant County|Silver City|US|3264|-10815|1
SVD|Argyle|Kingstown|VC|1316|-6115|2
SVG||Stavanger|NO|5888|564|2|Sola Air Station, Stavanger lufthavn, Sola
SVI|Eduardo Falla Solano|San Vicente Del Caguán|CO|215|-7477|1
SVJ||Svolvær|NO|6824|1467|1
SVL||Savonlinna|FI|6194|2895|1
SVN|Hunter Army Air Field|Savannah|US|3201|-8115|0
SVO|Sheremetyevo|Moscow|RU|5598|3739|2|Alexander S. Pushkin
SVP||Kuito|AO|-1240|1695|0
SVQ||Seville|ES|3742|-589|2|Sevilla, Sevilla Airport
SVR|Savissivik Heliport|Savissivik|GL|7602|-6512|0
SVS||Stevens Village|US|6602|-14906|0
SVU||Savusavu|FJ|-1680|17934|0
SVW|Sparrevohn LRRS|Sparrevohn|US|6110|-15557|0
SVX|Koltsovo|Yekaterinburg|RU|5674|6080|2
SVZ|Juan Vicente Gómez|San Antonio del Tachira|VE|784|-7244|1
SWA|Jieyang Chaoshan|Jieyang|CN|2355|11650|2
SWC||Stawell|AU|-3707|14274|0
SWD||Seward|US|6013|-14942|0
SWF|New York Stewart|Newburgh|US|4150|-7411|2
SWH||Swan Hill|AU|-3538|14353|0
SWL||San Vicente|PH|1052|11927|0
SWO||Stillwater|US|3616|-9709|1
SWQ|Sultan Muhammad Kaharuddin III|Sumbawa Besar|ID|-849|11741|0
SWS||Swansea|GB|5160|-407|0
SWT||Strezhevoy|RU|6071|7766|0
SWU||Suwon|KR|3724|12701|0
SWV|Severo-Evensk|Evensk|RU|6192|15923|0
SWX||Shakawe|BW|-1837|2183|0
SXB||Strasbourg|FR|4854|763|2
SXE|West Sale|Sale|AU|-3809|14697|0
SXI||Siri|IR|2591|5454|0
SXJ||Shanshan|CN|4291|9025|0
SXK|Mathilda Batlayeri|Saumlaki-Yamdena Island|ID|-785|13134|0
SXL||Sligo|IE|5428|-860|0
SXM|Princess Juliana|Sint Maarten|SX|1804|-6311|2|Saint Martin, Maho Beach, Simpson Bay
SXN|Sua Pan|Sowa|BW|-2055|2612|0
SXP||Nunam Iqua|US|6252|-16485|0
SXQ||Soldotna|US|6047|-15104|0
SXR||Srinagar|IN|3399|7477|2
SXV||Salem|IN|1178|7807|0
SXZ||Siirt|TR|3798|4184|0
SYA|Eareckson Air Station|Shemya|US|5271|17411|0
SYB|Seal Bay Seaplane Base|Seal Bay|US|5837|-15220|0
SYD|Sydney Kingsford Smith|Sydney|AU|-3395|15118|2|Mascot, RAAF Station Mascot
SYF|Silva Bay Seaplane Base|Gabriola Island|CA|4915|-12370|0
SYJ||Sirjan|IR|2955|5567|0
SYM|Pu'er Simao|Pu'er|CN|2279|10096|0
SYO||Shonai|JP|3881|13979|1
SYP|Ruben Cantu|Santiago|PA|809|-8095|0
SYQ|Tobías Bolaños|San Jose|CR|996|-8414|1
SYR|Syracuse Hancock|Syracuse|US|4311|-7611|2
SYS||Saskylakh|RU|7193|11408|1
SYT|Saint-Yan|L'Hôpital-le-Mercier|FR|4641|401|0
SYU|Warraber Island|Sue Islet|AU|-1021|14282|0
SYW||Sehwan Sharif|PK|2647|6772|0
SYX|Sanya Phoenix|Sanya|CN|1830|10941|2
SYY||Stornoway|GB|5822|-633|1
SYZ|Shiraz Shahid Dastghaib|Shiraz|IR|2954|5259|2
SZA||Soyo|AO|-614|1237|1
SZB|Sultan Abdul Aziz Shah|Kuala Lumpur|MY|313|10155|2|Subang SkyPark, Subang Airport
SZE||Semera|ET|1179|4099|0
SZF|Samsun-Çarşamba|Samsun|TR|4125|3657|1
SZG||Salzburg|AT|4779|1300|2
SZH|Shuozhou Zirun|Shuozhou|CN|3927|11269|1
SZI||Zaysan|KZ|4749|8489|0
SZJ|Siguanea|Isla de la Juventud|CU|2164|-8296|0
SZK||Skukuza|ZA|-2496|3159|1
SZL|Whiteman Air Force Base|Knob Noster|US|3873|-9355|0
SZV|Suzhou Guangfu|Suzhou|CN|3126|12040|0
SZX|Shenzhen Bao'an|Shenzhen|CN|2264|11380|2|Baoan, Huangtian Airport
SZY|Olsztyn-Mazury|Olsztyn|PL|5348|2094|1
SZZ|Solidarity Szczecin-Goleniów|Szczecin|PL|5358|1490|2|Glewice
TAB|A.N.R. Robinson|Scarborough|TT|1115|-6083|2
TAC|Daniel Z. Romualdez|Tacloban|PH|1123|12503|1
TAE||Daegu|KR|3589|12866|2
TAF|Oran Tafraoui|Oran|DZ|3554|-53|0
TAG|Bohol-Panglao|Panglao|PH|957|12377|2
TAH|Whitegrass|Tanna Island|VU|-1946|16922|1
TAI||Taiz|YE|1369|4414|1
TAK||Takamatsu|JP|3421|13402|2
TAL|Ralph M Calhoun Memorial|Tanana|US|6517|-15211|0
TAM|General Francisco Javier Mina|Ciudad Madero|MX|2229|-9787|1
TAO|Qingdao Jiaodong|Qingdao|CN|3636|12009|2
TAP||Tapachula|MX|1479|-9237|1
TAR|Taranto-Grottaglie Marcello Arlotta|Taranto|IT|4052|1740|0
TAS||Tashkent|UZ|4126|6928|2
TAT|Poprad-Tatry|Poprad|SK|4907|2024|1
TAY||Tartu|EE|5831|2669|1
TAZ|Dashoguz|Daşoguz|TM|4176|5984|2|Tashauz Airport, Dashkhovuz, Dashhowuz, Dasoguz
TBB|Dong Tac|Tuy Hoa|VN|1305|10933|1
TBF||Tabiteuea North|KI|-122|17478|0
TBG||Tabubil|PG|-528|14123|0
TBH|Tugdan|Tablas Island|PH|1231|12208|1
TBI|New Bight|Cat Island|BS|2432|-7545|1
TBJ|Tabarka-Aïn Draham|Tabarka|TN|3698|888|1
TBM|Tumbang Samba|Tumbang Samba-Borneo Island|ID|-147|11308|0
TBN|Waynesville-St. Robert|Fort Leonard Wood|US|3774|-9214|1
TBO||Tabora|TZ|-508|3283|0
TBP|Captain Pedro Canga Rodríguez|Tumbes|PE|-355|-8038|1
TBS||Tbilisi|GE|4167|4495|2
TBT||Tabatinga|BR|-426|-6994|1
TBU|Fua'amotu|Nuku'alofa|TO|-2124|-17515|2
TBW|Donskoye|Tambov|RU|5281|4148|0
TBZ||Tabriz|IR|3813|4624|2
TCA||Tennant Creek|AU|-1963|13418|1
TCB||Treasure Cay|BS|2675|-7739|1
TCC||Tucumcari|US|3518|-10360|0
TCD||Tarapacá|CO|-290|-6975|0
TCE|Tulcea Danube Delta|Tulcea|RO|4506|2871|0
TCG|Tacheng Qianquan|Tacheng|CN|4667|8334|0
TCL|Tuscaloosa National|Tuscaloosa|US|3322|-8761|0
TCM|McChord Air Force Base|Tacoma|US|4714|-12248|0
TCO|La Florida|Tumaco|CO|181|-7875|1
TCP||Taba|EG|2959|3478|1
TCQ|Coronel FAP Carlos Ciriani Santa Rosa|Tacna|PE|-1805|-7028|1
TCR||Tuticorin|IN|872|7803|0
TCS||Truth or Consequences|US|3324|-10727|0
TCT||Takotna|US|6299|-15603|0
TCX||Tabas|IR|3367|5689|0
TCZ|Tengchong Tuofeng|Baoshan|CN|2494|9849|1
TDD|Teniente Av. Jorge Henrich Arauz|Trinidad|BO|-1482|-6492|1
TDG||Tandag|PH|907|12617|0
TDK||Taldykorgan|KZ|4512|7844|1
TDL|Héroes de Malvinas|Tandil|AR|-3723|-5923|0
TDS||Sasereme|PG|-762|14287|0
TDX||Trat|TH|1227|10232|1
TEA||Tela|HN|1578|-8748|0
TEB|Teterboro|New York|US|4085|-7406|1
TEC||Telêmaco Borba|BR|-2432|-5065|0
TED||Thisted|DK|5707|871|0
TEE|Cheikh Larbi Tébessi|Tébessi|DZ|3543|812|1
TEF||Telfer|AU|-2172|12223|0
TEK||Tatitlek|US|6087|-14669|0
TEM||Temora|AU|-3442|14751|0
TEN|Tongren Fenghuang|Tongren|CN|2788|10931|1
TEQ|Tekirdağ Çorlu|Tekirdağ|TR|4114|2792|1
TER|Lajes|Praia da Vitória|PT|3876|-2709|1
TET||Tete|MZ|-1610|3364|2|Chingozi Airport, Matundo Airport
TEU||Manapouri|NZ|-4553|16765|0
TEV||Teruel|ES|4041|-122|0
TEX||Telluride|US|3795|-10791|1
TEZ||Tezpur|IN|2671|9278|1
TFF||Tefé|BR|-338|-6472|1
TFI||Tufi|PG|-908|14932|0
TFN|Tenerife Norte-Ciudad de La Laguna|Tenerife|ES|2848|-1634|2|Canary Islands, Los Rodeos, Terenife
TFS|Tenerife Sur|Tenerife|ES|2804|-1657|2|Tenerife South
TFU|Chengdu Tianfu|Chengdu|CN|3031|10444|2
TGA|Tengah Air Base|Western Water Catchment|SG|139|10371|0
TGD||Podgorica|ME|4236|1925|2|Podgorica Airbase, Golubovci Airbase, Aerodrom Podgorica
TGG|Sultan Mahmud|Kuala Terengganu|MY|538|10310|1
TGH|Tongoa|Tongoa Island|VU|-1689|16855|0
TGJ||Tiga|NC|-2110|16780|1
TGK|Taganrog Yuzhny|Taganrog|RU|4720|3885|0
TGM|Târgu Mureş Transilvania|Recea|RO|4647|2441|1
TGN|Latrobe Valley|Morwell|AU|-3821|14647|0
TGO||Tongliao|CN|4356|12220|1
TGP||Podkamennaya Tunguska|RU|6159|8999|0
TGQ||Tangará da Serra|BR|-1466|-5744|0
TGR|Touggourt Sidi Madhi|Touggourt|DZ|3307|609|1
TGT||Tanga|TZ|-509|3907|1
TGU|Toncontín|Tegucigalpa|HN|1406|-8722|1
TGZ|Angel Albino Corzo|Tuxtla Gutiérrez|MX|1656|-9303|1
THD|Tho Xuan|Thanh Hóa|VN|1990|10547|0
THE|Senador Petrônio Portela|Teresina|BR|-506|-4282|1
THG|Thangool|Biloela|AU|-2449|15058|1
THL||Tachileik|MM|2048|9994|1
THN|Trollhättan-Vänersborg|Trollhättan|SE|5832|1235|1
THO||Þórshöfn|IS|6622|-1533|0
THQ|Tianshui Maijishan|Tianshui|CN|3456|10586|1
THR|Mehrabad|Tehran|IR|3569|5131|2
THS||Sukhothai|TH|1724|9982|1
THU|Pituffik Space Base|Pituffik|GL|7653|-6870|0
THX||Turukhansk|RU|6580|8794|0
THZ||Tahoua|NE|1488|527|0
TIA||Tirana|AL|4141|1972|2
TID|Abdelhafid Boussouf Bou Chekif|Tiaret|DZ|3534|146|0
TIE||Tippi|ET|720|3542|0
TIF||Taif|SA|2148|4054|2|Taif Airport, Ta'if Airport, Taif Regional Airport
TIH|Tikehau|Tuherahera|PF|-1512|-14823|1
TIJ|General Abelardo L. Rodriguez|Tijuana|MX|3254|-11697|2
TIK|Tinker Air Force Base|Oklahoma City|US|3541|-9739|0
TIM|Mozes Kilangin|Timika|ID|-453|13689|1
TIN||Tindouf|DZ|2770|-817|1
TIQ|Francisco Manglona Borja / Tinian|Tinian Island|MP|1500|14562|1
TIR||Tirupati|IN|1363|7954|2
TIU||Timaru|NZ|-4430|17123|1
TIV||Tivat|ME|4240|1872|1
TIW|Tacoma Narrows|Tacoma|US|4727|-12258|1
TIX|Space Coast|Titusville|US|2851|-8080|0
TIZ||Tari|PG|-584|14295|0
TJA|Capitan Oriel Lea Plaza|Tarija|BO|-2156|-6470|1
TJG|Warukin|Tanta-Tabalong|ID|-222|11544|1
TJH|Konotori Tajima|Toyooka|JP|3551|13479|1
TJI||Trujillo|HN|1593|-8594|0
TJK||Tokat|TR|4032|3639|1
TJL|Plínio Alarcom|Três Lagoas|BR|-2075|-5168|0
TJM|Roshchino|Tyumen|RU|5718|6533|2|D. I. Mendeleev
TJQ|H A S Hanandjoeddin|Tanjung Pandan|ID|-274|10775|0
TJS|Tanjung Harapan|Tanjung Selor-Borneo Island|ID|284|11737|0
TJU||Kulob|TJ|3799|6981|2|Kuylab
TKA||Talkeetna|US|6232|-15009|0
TKC||Tiko|CM|409|936|0
TKD|Takoradi|Sekondi-Takoradi|GH|490|-177|1
TKE|Tenakee Seaplane Base|Tenakee Springs|US|5778|-13522|0
TKF|Truckee Tahoe|Truckee|US|3932|-12014|1
TKG|Radin Inten II|Bandar Lampung|ID|-525|10518|1
TKH|Takhli Royal Thai Air Force Base|Takhli|TH|1528|10030|0
TKJ|Tok Junction|Tok|US|6333|-14295|0
TKK|Chuuk|Weno Island|FM|746|15184|2
TKM||Taksimo|RU|5636|11493|0
TKN|Tokunoshima|Amagi|JP|2784|12888|1
TKP||Takapoto|PF|-1471|-14525|1
TKQ||Kigoma|TZ|-489|2967|0
TKS|Tokushima Awaodori|Tokushima|JP|3413|13461|2
TKT||Tak|TH|1690|9925|0
TKU||Turku|FI|6051|2226|2
TKV||Tatakoto|PF|-1736|-13845|0
TKX||Takaroa|PF|-1446|-14502|1
TLA||Teller|US|6524|-16634|0
TLC|Adolfo López Mateos|Toluca|MX|1934|-9957|2
TLE||Toliara|MG|-2338|4373|1
TLH||Tallahassee|US|3040|-8435|1
TLI|Sultan Bantilan|Toli Toli-Celebes Island|ID|112|12079|0
TLJ|Tatalina LRRS|Takotna|US|6289|-15598|0
TLL|Lennart Meri Tallinn|Tallinn|EE|5941|2483|2|Tallinna Lennujaam
TLM|Zenata - Messali El Hadj|Zenata|DZ|3501|-146|2|Tlemcen
TLN|Toulon-Hyères|Toulon|FR|4310|615|1
TLQ|Turpan Jiaohe|Turpan|CN|4303|8910|1
TLS|Toulouse-Blagnac|Toulouse|FR|4363|136|2|Airbus
TLT||Tuluksak|US|6109|-16092|0
TLU|Golfo de Morrosquillo|Santiago de Tolú|CO|951|-7559|0
TLV|Ben Gurion|Tel Aviv|IL|3201|3489|2
TLX|Panguilemo|Talca|CL|-3538|-7160|0
TLY||Plastun|RU|4481|13629|0
TMB|Miami Executive|Miami|US|2565|-8043|0
TMC|Tambolaka|Radamata|ID|-941|11924|0
TME|Gustavo Vargas|Tame|CO|645|-7176|1
TMF||Thimarafushi|MV|221|7315|0
TMG||Tomanggong|MY|540|11866|0
TMH||Tanah Merah|ID|-610|14030|1
TMI||Tumling Tar|NP|2732|8719|0
TMJ||Termez|UZ|3729|6731|1
TML|Yakubu Tali|Tamale|GH|955|-87|2
TMM|Toamasina Ambalamanasy|Toamasina|MG|-1811|4939|2
TMO||Tumeremo|VE|725|-6153|0
TMP|Tampere-Pirkkala|Tampere|FI|6141|2360|2
TMR|Aguenar - Hadj Bey Akhamok|Tamanrasset|DZ|2281|545|2
TMS||São Tomé|ST|38|671|2
TMT|Trombetas|Oriximiná|BR|-149|-5640|1
TMW||Tamworth|AU|-3108|15085|1
TMX||Timimoun|DZ|2924|28|1
TNA|Jinan Yaoqiang|Jinan|CN|3686|11722|2
TNC|Tin City Long Range Radar Station|Tin City|US|6556|-16792|0
TND|Alberto Delgado|Trinidad|CU|2179|-8000|1
TNE|New Tanegashima|Tanegashima|JP|3061|13099|1
TNF||Toussus-le-Noble|FR|4875|211|0
TNG|Tangier Ibn Battuta|Tangier|MA|3573|-592|2|Tanger-Boukhalef Airport
TNH|Tonghua Sanyuanpu|Tonghua|CN|4205|12573|1
TNJ|Raja Haji Fisabilillah|Tanjung Pinang-Bintan Island|ID|92|10453|1
TNK||Tununak|US|6057|-16525|0
TNN||Tainan|TW|2295|12021|2
TNR|Ivato|Antananarivo|MG|-1880|4748|2
TNW|Jumandy|Ahuano|EC|-106|-7758|0
TOD|Tioman|Tioman Island|MY|282|10416|1
TOE|Tozeur Nefta|Tozeur|TN|3394|811|1
TOF|Tomsk Kamov|Tomsk|RU|5638|8521|2|Bogashevo Airport
TOG||Togiak|US|5905|-16040|0
TOI||Troy|US|3186|-8601|0
TOJ|Madrid-Torrejón|Madrid|ES|4049|-346|0
TOL|Eugene F. Kranz Toledo Express|Toledo|US|4159|-8381|1
TOM|Tombouktou|Timbuktu|ML|1673|-301|2|Timbuctoo Airport, Tombouctou Airport, Tumbutu Airport
TOP|Philip Billard|Topeka|US|3907|-9562|0
TOQ|Barriles|Tocopilla|CL|-2214|-7006|0
TOS||Tromsø|NO|6968|1892|2|Langnes, Tromso
TOU||Touho|NC|-2079|16526|1
TOW|Toledo - Luiz Dalcanale Filho|Toledo|BR|-2469|-5370|0
TOY|Toyama Kitokito|Toyama|JP|3665|13719|1
TPA||Tampa|US|2798|-8253|2
TPC||Tarapoa|EC|-12|-7634|0
TPE|Taiwan Taoyuan|Taoyuan|TW|2508|12123|2|Taoyuan County
TPH||Tonopah|US|3806|-11709|0
TPI||Tapini|PG|-836|14699|0
TPJ||Taplejung|NP|2735|8770|1
TPL|Draughon Miller Central Texas|Temple|US|3115|-9741|0
TPP|Cadete FAP Guillermo Del Castillo Paredes|Tarapoto|PE|-651|-7637|1
TPQ|Amado Nervo National|Tepic|MX|2142|-10484|1
TPS|Vincenzo Florio|Trapani|IT|3791|1249|1
TQA|Tasiusaq Heliport|Tasiusaq|GL|7337|-5606|0
TQD|Al Taqaddum Air Base|Al Habbaniyah|IQ|3334|4360|0
TQI|Tiniteqilaaq Heliport|Tiniteqilaaq|GL|6589|-3778|0
TQO|Felipe Carrillo Puerto|Tulum|MX|2017|-8766|2
TQR|San Domino Island Heliport|Tremiti Islands|IT|4212|1549|0
TQS|Captain Ernesto Esguerra Cubides Air Base|Tres Esquinas|CO|75|-7523|0
TRA||Tarama|JP|2465|12468|1
TRC|Francisco Sarabia Tinoco|Torreón|MX|2556|-10340|1
TRD||Trondheim|NO|6346|1092|2
TRE|Tiree|Balemartine|GB|5650|-687|1
TRF||Sandefjord|NO|5919|1026|2|Torp
TRG||Tauranga|NZ|-3767|17620|1
TRI|Tri-Cities Regional TN/VA|Blountville|US|3648|-8241|1
TRK|Juwata|Tarakan|ID|333|11756|1
TRM|Jacqueline Cochran|Palm Springs|US|3363|-11616|0
TRN||Turin|IT|4520|765|2|Torino-Caselle Airport, Sandro Pertini Airport
TRO||Taree|AU|-3189|15251|0
TRQ||Tarauacá|BR|-816|-7078|0
TRR|China Bay|Trincomalee|LK|854|8118|1
TRS||Trieste|IT|4583|1347|2
TRT||Toraja|ID|-318|11992|1
TRU|Capitán FAP Carlos Martínez de Pinillos|Trujillo|PE|-808|-7911|2
TRV||Thiruvananthapuram|IN|848|7692|2
TRW|Bonriki|Tarawa|KI|138|17315|2|Mullinix
TRZ||Tiruchirappalli|IN|1076|7872|2|Trichy, Trichinopoly, RAF Kajamalai
TSA|Taipei Songshan|Taipei|TW|2507|12155|2|Sungshan Airport
TSB||Tsumeb|NA|-1926|1773|0
TSF||Treviso|IT|4565|1219|2|Venice-Treviso, Treviso-Sant'Angelo
TSJ||Tsushima|JP|3428|12933|1
TSM||Taos|US|3645|-10568|1
TSN|Tianjin Binhai|Tianjin|CN|3912|11735|2
TSR|Timișoara Traian Vuia|Timişoara|RO|4581|2134|2|Giarmata Airport, Temeschburg, Temeswar, Temeschwar, Banat
TSS|East 34th Street Heliport|New York|US|4074|-7397|0
TST||Trang|TH|751|9962|1
TSV||Townsville|AU|-1925|14677|1
TTA||Tan Tan|MA|2845|-1116|1
TTC|Las Breas|Taltal|CL|-2556|-7038|0
TTD|Portland Troutdale|Portland|US|4555|-12240|0
TTE|Sultan Babullah|Ternate|ID|83|12738|1
TTG|General Enrique Mosconi|Tartagal|AR|-2262|-6379|0
TTH|Thumrait Air Base|Thumrait|OM|1767|5402|0
TTJ|Tottori Sand Dunes Conan|Tottori|JP|3553|13417|1
TTN|Trenton Mercer|Trenton|US|4028|-7481|1
TTS||Tsaratanana|MG|-1675|4762|0
TTT||Taitung|TW|2275|12110|1
TTU|Sania Ramel|Tétouan|MA|3559|-532|2|Saniat R'mel, Saniet R'mel
TTW|Tissa Tank Waterdrome|Tissamaharama|LK|629|8129|0
TUA|Lieutenant Colonel Luis A. Mantilla|Tulcán|EC|81|-7771|1
TUB||Tubuai|PF|-2337|-14952|1
TUC|Teniente Benjamín Matienzo|San Miguel de Tucumán|AR|-2684|-6510|2
TUD||Tambacounda|SN|1374|-1365|0
TUF|Tours Val de Loire|Tours|FR|4743|73|1
TUG||Tuguegarao|PH|1764|12173|1
TUI|Turaif Domestic|Turaif|SA|3169|3873|1
TUK||Turbat|PK|2598|6303|2
TUL||Tulsa|US|3620|-9589|2
TUM|Tumut Aerodrome|Tumut|AU|-3527|14824|0
TUN|Tunis Carthage|Tunis|TN|3685|1023|2
TUO||Taupo|NZ|-3874|17608|1
TUP||Tupelo|US|3427|-8877|1
TUR||Tucuruí|BR|-379|-4972|1
TUS||Tucson|US|3212|-11094|2
TUU|Prince Sultan bin Abdulaziz|Tabuk|SA|2837|3662|2|Tabuk Airport, Tabuk Regional Airport
TUV||Tucupita|VE|909|-6209|0
TVC|Cherry Capital|Traverse City|US|4474|-8558|1
TVF||Thief River Falls|US|4807|-9618|1
TVL|Lake Tahoe|South Lake Tahoe|US|3889|-12000|0
TVS|Tangshan Sannühe|Tangshan|CN|3972|11800|0
TVT|Tashkent-Humo|Tashkent|UZ|4131|6940|0
TVU||Matei|FJ|-1669|-17988|0
TVY||Dawei|MM|1410|9820|1
TWA||Twin Hills|US|5907|-16027|0
TWC|Tumxuk Tangwangcheng|Tumxuk|CN|3989|7923|0
TWF|Joslin Field Magic Valley|Twin Falls|US|4248|-11449|1
TWT|Sanga Sanga|Bongao|PH|505|11974|1
TWU||Tawau|MY|431|11812|1
TWZ|Pukaki|Twitzel|NZ|-4424|17012|0
TXC||Orsha|BY|5444|3030|0
TXE|Rembele|Takengon|ID|472|9685|1
TXK||Texarkana|US|3345|-9399|1
TXN|Huangshan Tunxi|Huangshan|CN|2973|11826|2
TYB||Tibooburra|AU|-2945|14206|0
TYF||Torsby|SE|6016|1299|1
TYL|Captain Victor Montes Arias|Talara|PE|-458|-8125|1
TYM||Staniel Cay|BS|2417|-7644|0
TYN|Taiyuan Wusu|Taiyuan|CN|3775|11263|2
TYR|Tyler Pounds|Tyler|US|3235|-9540|1
TYS|McGhee Tyson|Knoxville|US|3581|-8399|2
TZA|Sir Barry Bowen|Belize City|BZ|1752|-8820|1
TZL||Tuzla|BA|4446|1872|2
TZN|Congo Town|Andros|BS|2416|-7759|1
TZX||Trabzon|TR|4100|3979|1
UAB|İncirlik Air Base|Sarıçam|TR|3700|3543|0
UAH||Ua Huka|PF|-894|-13955|0
UAI|Commander in Chief of FALINTIL, Kay Rala Xanana Gusmão,|Suai|TL|-930|12529|1
UAK||Narsarsuaq|GL|6116|-4542|0
UAM|Andersen Air Force Base|Yigo|GU|1358|14493|0
UAP||Ua Pou|PF|-935|-14008|0
UAQ|Domingo Faustino Sarmiento|San Juan|AR|-3157|-6842|1
UAR||Bouarfa|MA|3251|-198|1
UBA|Mário de Almeida Franco|Uberaba|BR|-1977|-4796|1
UBB||Mabuiag Island|AU|-995|14220|0
UBJ|Yamaguchi Ube|Ube|JP|3393|13128|1
UBN|Ulaanbaatar Chinggis Khaan|Ulaanbaatar|MN|4765|10682|2
UBP||Ubon Ratchathani|TH|1525|10487|1
UCB|Ulanqab Jining|Ulanqab|CN|4113|11311|1
UCT||Ukhta|RU|6357|5380|1
UDE|Volkel Air Base|Uden|NL|5166|571|0
UDI|Ten. Cel. Aviador César Bombonato|Uberlândia|BR|-1888|-4823|1
UDJ||Uzhhorod|UA|4863|2226|0
UDR|Maharana Pratap|Udaipur|IN|2462|7390|1
UEL||Quelimane|MZ|-1786|3687|1
UEO||Kumejima|JP|2636|12671|1
UET||Quetta|PK|3025|6694|2
UFA||Ufa|RU|5456|5587|2
UGA||Bulgan|MN|4885|10348|1
UGC||Urgench|UZ|4158|6064|2
UGI|San Juan /Uganik/ Seaplane Base|San Juan|US|5773|-15332|0
UGO||Uige|AO|-760|1503|0
UGU|Bilorai|Bilogai|ID|-374|13703|1
UHE|Kunovice|Uherské Hradiště|CZ|4903|1744|0
UIB|El Caraño|Quibdó|CO|569|-7664|1
UIH|Phu Cat|Quy Nohn|VN|1396|10904|1
UII|Utila|Utila Island|HN|1611|-8688|0
UIN||Quincy|US|3994|-9119|1
UIO|Mariscal Sucre|Quito|EC|-13|-7835|2
UIP|Quimper-Cornouaille|Quimper/Pluguffan|FR|4797|-417|0
UIT|Jaluit|Jabor Jaluit Atoll|MH|591|16964|0
UJE||Ujae Atoll|MH|893|16576|0
UKB||Kobe|JP|3463|13522|2
UKE|Utkela|Bhawanipatna|IN|2010|8318|1
UKG||Ust-Kuyga|RU|7001|13565|0
UKI||Ukiah|US|3913|-12320|0
UKK|Oskemen|Ust-Kamenogorsk|KZ|5004|8250|2|Ust-Kamennogorsk Airport
UKS||Sevastopol|UA|4469|3357|0
UKX||Ust-Kut|RU|5686|10573|1
ULA|Capitan D Daniel Vazquez|San Julian|AR|-4931|-6780|0
ULD|Prince Mangosuthu Buthelezi|Ulundi|ZA|-2832|3142|0
ULG|Ölgii Mongolei|Ölgii|MN|4899|8992|1
ULH||Al-Ula|SA|2648|3812|2
ULK||Lensk|RU|6072|11483|1
ULN|Buyant-Ukhaa|Ulaanbaatar|MN|4784|10677|0
ULO||Ulaangom|MN|5007|9194|1
ULP||Quilpie|AU|-2661|14425|1
ULQ|Heriberto Gíl Martínez|Tuluá|CO|409|-7624|0
ULU||Gulu|UG|281|3227|1
ULV|Ulyanovsk Baratayevka|Ulyanovsk|RU|5427|4823|1
ULY|Ulyanovsk Vostochny|Ulyanovsk|RU|5440|4880|1
ULZ|Donoi|Uliastai|MN|4771|9653|0
UMB||Kalumbila|ZM|-1225|2544|0
UMD|Uummannaq Heliport|Uummannaq|GL|7068|-5211|0
UME||Umeå|SE|6379|2028|2
UMS||Ust-Maya|RU|6036|13444|0
UMU|Orlando de Carvalho|Umuarama|BR|-2380|-5331|0
UNA|Una-Comandatuba|Una|BR|-1535|-3900|0
UND||Kunduz|AF|3667|6891|0
UNG||Kiunga|PG|-613|14128|0
UNI||Union Island|VC|1260|-6141|1
UNK||Unalakleet|US|6389|-16080|1
UNN||Ranong|TH|978|9859|1
UOL|Buol - Pogogul|Buol|ID|110|12141|0
UOX|University Oxford|Oxford|US|3438|-8954|0
UPB|Playa Baracoa|Havana|CU|2303|-8258|0
UPG|Sultan Hasanuddin|Makassar|ID|-508|11955|2
UPL||Upala|CR|1089|-8502|0
UPN|Uruapan - Licenciado y General Ignacio Lopez Rayon|Uruapan|MX|1940|-10204|1
URA|Manshuk Mametova|Uralsk|KZ|5115|5154|2|Podstepnyy, Oral Ak Zhol Airport
URC|Ürümqi Tianshan|Ürümqi|CN|4391|8748|2|Urumqi Diwopu Airport, Diwopu
URE||Kuressaare|EE|5823|2251|1
URG|Rubem Berta|Uruguaiana|BR|-2978|-5704|1
URJ||Uray|RU|6010|6483|1
URO|Rouen Vallée de Seine|Rouen|FR|4938|118|0
URS|Kursk East|Kursk|RU|5175|3630|0
URT||Surat Thani|TH|913|9914|1
URY|Gurayat Domestic|Gurayat|SA|3141|3728|1
USA|Concord-Padgett|Concord|US|3539|-8071|1
USH|Ushuaia - Malvinas Argentinas|Ushuaia|AR|-5484|-6830|1
USJ||Usharal|KZ|4619|8083|0
USK||Usinsk|RU|6600|5737|1
USM|Samui|Koh Samui|TH|955|10006|2
USN||Ulsan|KR|3559|12935|1
USQ||Uşak|TR|3868|2947|0
USR||Ust-Nera|RU|6455|14312|1
UST|Northeast Florida|St Augustine|US|2996|-8134|1
USU|Francisco B. Reyes (Busuanga)|Coron|PH|1212|12010|1
UTH||Udon Thani|TH|1739|10279|2
UTI|Utti Air Base|Utti / Valkeala|FI|6090|2694|0
UTK|Utirik|Utirik Island|MH|1122|16985|0
UTN||Upington|ZA|-2840|2126|1
UTO|Indian Mountain LRRS|Utopia Creek|US|6599|-15370|1
UTP|U-Tapao-Rayong-Pattaya|Rayong|TH|1268|10100|2|Utapao, U-Taphao
UTS||Ust-Tsylma|RU|6544|5220|0
UTT|K. D. Matanzima|Mthatha|ZA|-3155|2867|1
UTW||Queenstown|ZA|-3192|2688|0
UUA||Bugulma|RU|5464|5280|1
UUD|Baikal|Ulan Ude|RU|5181|10744|2|Mukhino Airport, Ulan-Ude Airport
UUN||Baruun Urt|MN|4666|11329|0
UUS||Yuzhno-Sakhalinsk|RU|4689|14272|2|Khomutovo
UVE||Ouvéa|NC|-2064|16657|1
UVF|Hewanorra|Vieux Fort|LC|1373|-6095|2
UVI|José Cleto|União da Vitória|BR|-2623|-5107|0
UYL||Nyala|SD|1205|2496|1
UYN|Yulin Yuyang|Yulin|CN|3836|10959|1
UYU|Joya Andina|Quijarro|BO|-2044|-6686|2
UZC|Ponikve|Stapari|RS|4390|1970|0
UZR||Urzhar|KZ|4709|8167|0
UZU||Curuzu Cuatia|AR|-2977|-5798|0
VAA||Vaasa|FI|6305|2176|2
VAD|Moody Air Force Base|Valdosta|US|3097|-8319|0
VAF|Valence-Chabeuil|Chabeuil|FR|4492|497|0
VAG|Major Brigadeiro Trompowsky|Varginha|BR|-2159|-4547|0
VAI||Vanimo|PG|-269|14130|1
VAK||Chevak|US|6154|-16560|0
VAL||Valença|BR|-1330|-3899|0
VAM|Villa|Maamigili|MV|347|7283|1
VAN|Van Ferit Melen|Van|TR|3847|4333|1
VAO||Suavanao|SB|-759|15873|0
VAQ||Vanavara|RU|6036|10231|1
VAR||Varna|BG|4323|2783|2|Aksakovo
VAS|Sivas Nuri Demirağ|Sivas|TR|3981|3690|1
VAV|Vava'u|Vava'u Island|TO|-1859|-17396|2|Vavau, Lupepau'u
VAW||Vardø|NO|7036|3104|1
VBG|Vandenberg Space Force Base|Lompoc|US|3474|-12058|0
VBS|Brescia Gabriele d'Annunzio|Montichiari|IT|4543|1033|1
VBV||Vanua Balavu|FJ|-1727|-17898|0
VBY||Visby|SE|5766|1835|2
VCA||Can Tho|VN|1008|10571|2|Binh Thuy Air Base
VCE|Venice Marco Polo|Venice|IT|4551|1235|2|Venezia-Tessera, Venice-Tessera
VCL|Chu Lai|Tam Nghĩa|VN|1540|10871|0
VCP|Viracopos|Campinas|BR|-2301|-4713|2
VCS||Con Dao|VN|873|10663|1
VCT||Victoria|US|2885|-9692|1
VDC|Glauber de Andrade Rocha|Vitória da Conquista|BR|-1491|-4091|1
VDE|El Hierro|El Hierro Island|ES|2781|-1789|1
VDH||Dong Hoi|VN|1752|10659|1
VDM|Gobernador Castello|Viedma / Carmen de Patagones|AR|-4087|-6300|1
VDO||Van Don|VN|2112|10742|1
VDP||Valle de La Pascua|VE|922|-6599|0
VDR||Villa Dolores|AR|-3195|-6515|0
VDS||Vadsø|NO|7007|2984|1
VDZ|Valdez Pioneer Field|Valdez|US|6113|-14625|1
VEE||Venetie|US|6701|-14637|0
VEL||Vernal|US|4044|-10951|1
VEO||Severo-Yeniseysk|RU|6037|9301|1
VER|General Heriberto Jara|Veracruz|MX|1914|-9619|2
VEY||Vestmannaeyjar|IS|6342|-2028|0
VFA||Victoria Falls|ZW|-1810|2584|2
VGA||Vijayawada|IN|1653|8080|2
VGD||Vologda|RU|5928|3994|0
VGO||Vigo|ES|4223|-863|1
VGT|North Las Vegas|Las Vegas|US|3621|-11519|0
VHC||Saurimo|AO|-969|2043|0
VHM|Vilhelmina South Lapland|Vilhelmina|SE|6458|1683|1
VHV||Verkhnevilyuisk|RU|6346|12027|0
VHY|Vichy-Charmeil|Vichy|FR|4617|340|0
VIE||Vienna|AT|4811|1657|2
VIG|Juan Pablo Pérez Alfonso|El Vigía|VE|862|-7167|1
VII||Vinh|VN|1874|10567|1
VIJ|Virgin Gorda|Spanish Town|VG|1845|-6443|1
VIL||Dakhla|EH|2372|-1593|2|Villa Cisneros, Dajla, Oued Ed-Dahab
VIN|Vinnytsia/Gavyryshivka|Vinnitsa|UA|4924|2861|0
VIP|Payerne Air Base|Payerne|CH|4684|692|0
VIR|Virginia|Durban|ZA|-2977|3106|0
VIS||Visalia|US|3632|-11939|0
VIT||Vitoria|ES|4288|-272|1
VIX|Eurico de Aguiar Salles|Vitória|BR|-2026|-4028|2|Goiabeiras Airport
VIY|Vélizy-Villacoublay Air Base|Vélizy-Villacoublay|FR|4877|220|0
VJB|Xai-Xai Chongoene|Xai-Xai|MZ|-2489|3375|0
VKG||Rach Gia|VN|996|10513|1
VKO|Vnukovo|Moscow|RU|5559|3726|2
VKT||Vorkuta|RU|6749|6399|1
VKV|Vaskovo|Arkhangelsk|RU|6444|4042|0
VLC||Valencia|ES|3949|-48|2
VLD||Valdosta|US|3078|-8328|1
VLG||Villa Gesell|AR|-3724|-5703|0
VLI|Bauerfield|Port Vila|VU|-1770|16832|2|Efate Field, Vila Field, McDonald Field, Bauer Field
VLL||Valladolid|ES|4171|-485|1
VLM|Teniente Coronel Rafael Pabón|Villamontes|BO|-2126|-6341|0
VLN|Arturo Michelena|Valencia|VE|1015|-6793|2
VLR||Vallenar|CL|-2860|-7076|0
VLS|Valesdir|Epi Island|VU|-1680|16818|0
VLU||Velikiye Luki|RU|5638|3061|0
VLV|Dr. Antonio Nicolás Briceño|Valera|VE|934|-7058|1
VLY|Anglesey|Angelsey|GB|5325|-454|0
VME|Villa Reynolds|Villa Mercedes|AR|-3373|-6539|0
VMI|Doctor Juan Plate National|Puerto Vallemi|PY|-2216|-5794|0
VMU||Baimuru|PG|-750|14482|1
VNE|Vannes-Meucon|Vannes/Meucon|FR|4772|-272|0
VNO||Vilnius|LT|5463|2529|2
VNS|Lal Bahadur Shastri|Varanasi|IN|2545|8286|2|Babatpur Airport, Varanasi Airport
VNX|Vilankulo|Vilanculo|MZ|-2202|3531|1
VNY||Van Nuys|US|3421|-11849|0
VOD||Vodochody|CZ|5022|1440|0
VOG||Volgograd|RU|4878|4434|2|Gumrak Airport
VOH||Vohemar|MG|-1338|5000|0
VOK|Volk Field|Camp Douglas|US|4394|-9025|0
VOL|Nea Anchialos National|Volos|GR|3922|2279|1
VOZ||Voronezh|RU|5181|3923|1
VPE|Ngjiva Pereira|Ngiva|AO|-1704|1568|1
VPN||Vopnafjörður|IS|6572|-1485|1
VPS|Destin-Fort Walton Beach|Valparaiso|US|3048|-8652|1
VPY||Chimoio|MZ|-1915|3343|1
VPZ|Porter County|Valparaiso|US|4145|-8701|0
VQQ|Cecil|Jacksonville|US|3022|-8188|0
VQS|Antonio Rivera Rodriguez|Vieques|PR|1813|-6549|1
VRA|Juan Gualberto Gomez|Matanzas|CU|2303|-8144|2|Varadero
VRB||Vero Beach|US|2766|-8042|1
VRC||Virac|PH|1358|12421|1
VRE||Vredendal|ZA|-3164|1854|0
VRK|Varkaus|Varkaus / Joroinen|FI|6217|2787|0
VRL||Vila Real|PT|4127|-772|1
VRN|Verona Villafranca Valerio Catullo|Verona|IT|4539|1089|2|Valerio Catullo Airport, Villafranca Airport
VRO|Kawama|Santa Marta|CU|2312|-8130|0
VRU||Vryburg|ZA|-2698|2473|0
VRY|Værøy Heliport|Værøy|NO|6765|1273|0
VSA|Carlos Rovirosa Pérez|Villahermosa|MX|1799|-9282|2
VSE|Aerodromo Goncalves Lobato (Viseu|Viseu|PT|4073|-789|1
VST|Stockholm Västerås|Stockholm|SE|5959|1663|2
VSV||Shravasti|IN|2750|8203|0
VTB|Vitebsk Vostochny|Vitebsk|BY|5513|3035|0
VTE|Wattay|Vientiane|LA|1799|10257|2
VTM|Nevatim Air Base|Beersheba|IL|3121|3501|0
VTN|Miller Field|Valentine|US|4286|-10055|0
VTU|Hermanos Ameijeiras|Las Tunas|CU|2099|-7694|1
VTZ|Alluri Sitarama Raju|Visakhapatnam|IN|1797|8350|2|Vizag
VUP|Alfonso López Pumarejo|Valledupar|CO|1044|-7325|1
VUS||Velikiy Ustyug|RU|6079|4626|1
VVC|Vanguardia|Villavicencio|CO|417|-7361|1
VVI|Viru Viru|Santa Cruz|BO|-1764|-6314|2
VVO||Vladivostok|RU|4340|13215|2
VVZ|Illizi Takhamalt|Illizi|DZ|2672|862|1
VXC||Lichinga|MZ|-1327|3527|1
VXE|Cesaria Evora|São Pedro|CV|1683|-2506|2
VXO|Växjö Kronoberg|Växjö|SE|5693|1473|1
VYI||Vilyuisk|RU|6376|12169|1
WAA||Wales|US|6562|-16810|0
WAE|Wadi Al Dawasir Domestic|Wadi Al Dawasir|SA|2050|4520|1
WAG||Wanganui|NZ|-3996|17502|1
WAI|Ambalabe|Antsohihy|MG|-1490|4799|0
WAT||Waterford|IE|5219|-709|0
WAW|Warsaw Chopin|Warsaw|PL|5217|2097|2|Warszawa
WBB||Stebbins|US|6352|-16228|0
WBG|Schleswig Air Base|Jagel|DE|5446|952|0
WBM||Wapenamanda|PG|-564|14389|1
WBQ||Beaver|US|6636|-14741|0
WCH|Nuevo Chaitén|Chaitén|CL|-4278|-7283|0
WDH|Hosea Kutako|Windhoek|NA|-2248|1747|2|J.G. Strijdom Airport
WDN|Waldron Airstrip|Eastsound|US|4871|-12302|0
WDS|Shiyan Wudangshan|Shiyan|CN|3259|11091|1
WEF|Weifang Nanyuan|Weifang|CN|3665|11912|1
WEH|Weihai Dashuibo|Weihai|CN|3719|12223|1
WEI||Weipa|AU|-1268|14192|1
WFB|Ketchikan Harbor Seaplane Base|Ketchikan|US|5535|-13168|0
WFI||Fianarantsoa|MG|-2144|4711|0
WGA||Wagga Wagga|AU|-3516|14747|1
WGE||Walgett|AU|-3003|14813|1
WGN|Shaoyang Wugang|Shaoyang|CN|2681|11064|1
WGP|Umbu Mehang Kunda|Waingapu-Sumba Island|ID|-967|12030|0
WGT||Wangaratta|AU|-3642|14631|0
WHA|Wuhu Xuanzhou|Wuhu|CN|3110|11867|1
WHB||Eliwana|AU|-2243|11689|0
WHD|Hyder Seaplane Base|Hyder|US|5590|-13001|0
WHK||Whakatāne|NZ|-3792|17692|1
WHN|Wuhan Hannan|Wuhan|CN|3026|11406|0
WIC|Wick John O'Groats|Wick|GB|5846|-309|1
WIE|Wiesbaden Army Airfield|Wiesbaden|DE|5005|833|0
WIL|Nairobi Wilson|Nairobi|KE|-132|3681|1
WIN||Winton|AU|-2236|14309|1
WIR||Wairoa|NZ|-3901|17740|0
WJF|General William J Fox Airfield|Lancaster|US|3474|-11822|0
WJR||Wajir|KE|173|4009|1
WJU||Wonju|KR|3744|12796|1
WKA||Wanaka|NZ|-4472|16925|1
WKB||Warracknabeal|AU|-3632|14242|0
WKF|Waterkloof Air Force Base|Pretoria|ZA|-2583|2822|0
WKJ||Wakkanai|JP|4540|14180|1
WKK|Aleknagik / New|Aleknagik|US|5928|-15862|1
WLG||Wellington|NZ|-4133|17481|2
WLH||Walaha|VU|-1541|16769|0
WLK||Selawik|US|6660|-15999|0
WLS|Hihifo|Wallis Island|WF|-1324|-17620|2
WMC||Winnemucca|US|4090|-11781|0
WME||Mount Keith|AU|-2729|12055|0
WMH|Ozark|Mountain Home|US|3637|-9247|0
WMI|Warsaw Modlin|Warsaw|PL|5245|2065|2|Warszawa
WMN||Maroantsetra|MG|-1544|4969|1
WMO||White Mountain|US|6469|-16341|0
WMR||Mananara Nord|MG|-1616|4977|0
WMT|Zunyi Maotai|Zunyi|CN|2796|10644|1
WMX||Wamena|ID|-410|13895|1
WNA||Napakiak|US|6069|-16198|0
WNH|Wenshan Puzhehei|Wenshan|CN|2356|10433|0
WNI|Matahora|Wangi-wangi Island|ID|-529|12364|1
WNN||Wunnumin Lake|CA|5289|-8929|0
WNP||Naga|PH|1358|12327|1
WNR||Windorah|AU|-2541|14267|1
WNS|Shaheed Benazirabad|Nawabashah|PK|2622|6839|1
WNZ|Wenzhou Longwan|Wenzhou|CN|2791|12085|2|Wenzhou Yongqiang Airport
WOE|Woensdrecht Air Base|Hoogerheide|NL|5145|434|0
WOL|Shellharbour|Albion Park Rail|AU|-3456|15079|0
WOS|Wonsan Kalma|Wonsan|KP|3917|12749|1
WPC||Pincher Creek|CA|4952|-11400|0
WPL|Powell Lake Seaplane Base|Powell River|CA|4989|-12453|0
WPR|Captain Fuentes Martinez|Porvenir|CL|-5325|-7032|0
WPU|Guardia Marina Zañartu|Puerto Williams|CL|-5493|-6763|1
WRB|Robins Air Force Base|Warner Robins|US|3264|-8359|0
WRE||Whangarei|NZ|-3577|17436|1
WRG||Wrangell|US|5648|-13237|1
WRI|Mc Guire Air Force Base|Wrightstown|US|4002|-7459|0
WRL||Worland|US|4397|-10795|0
WRO|Copernicus Wrocław|Wrocław|PL|5110|1688|2|Strachowice, Breslau, Wroclaw
WRT|Warton Aerodrome|Warton|GB|5375|-288|0
WRY||Westray|GB|5935|-295|0
WSI|Western Sydney International (Nancy-Bird Walton)|Sydney|AU|-3388|15071|2|Badgerys Creek
WSK|Chongqing Wushan|Wushan|CN|3107|10971|0
WSN|South Naknek Number 2|South Naknek|US|5870|-15701|0
WST|Westerly State|Westerly|US|4135|-7180|1
WSX|Westsound/WSX Seaplane Base|West Sound|US|4862|-12296|0
WSZ||Westport|NZ|-4174|17158|1
WTA||Tambohorano|MG|-1748|4397|0
WTB|Toowoomba Wellcamp|Toowoomba|AU|-2756|15179|2|Brisbane West Wellcamp
WTE||Wotje|MH|946|17024|0
WTK||Noatak|US|6756|-16298|0
WTL||Tuntutuliak|US|6035|-16265|0
WTN|RAF Waddington|Lincoln|GB|5317|-52|0
WTO||Wotho Island|MH|1017|16600|0
WUA||Wuhai|CN|3979|10680|1
WUH|Wuhan Tianhe|Wuhan|CN|3077|11421|2
WUN||Wiluna|AU|-2663|12022|1
WUS|Nanping Wuyishan|Wuyishan|CN|2770|11800|1
WUT|Xinzhou Wutaishan|Xinzhou|CN|3860|11297|0
WUU||Wau|SS|773|2798|1
WUX|Sunan Shuofang|Wuxi|CN|3150|12043|2|Wuxi Airport
WUZ|Wuzhou Xijiang|Wuzhou|CN|2340|11109|1
WVB||Walvis Bay|NA|-2298|1465|2|SAAFB Rooikop
WVK||Manakara|MG|-2212|4802|0
WWA||Wasilla|US|6157|-14954|0
WWD|Cape May County|Wildwood|US|3901|-7491|0
WWK||Wewak|PG|-358|14367|1
WWP|Whale Pass Seaplane Float Harbor Facility|Whale Pass|US|5612|-13312|0
WWR|West Woodward|Woodward|US|3644|-9952|0
WWT||Mertarvik|US|6081|-16450|0
WWY||West Wyalong|AU|-3394|14719|0
WXN|Wanzhou Wuqiao|Wanzhou|CN|3080|10843|0
WYA||Whyalla|AU|-3306|13751|1
WYE||Yengema|SL|861|-1105|0
WYS|Yellowstone|West Yellowstone|US|4469|-11112|1
XAI|Xinyang Minggang|Xinyang|CN|3254|11408|1
XAP|Serafin Enoss Bertaso|Chapecó|BR|-2713|-5266|1
XBE||Bearskin Lake|CA|5397|-9103|0
XBJ||Birjand|IR|3290|5928|2
XCH|Christmas Island|Flying Fish Cove|CX|-1045|10569|1
XCR|Chalons Vatry airport|Chalons en Champagne|FR|4877|421|1
XEN|Xingcheng Air Base|Huludao|CN|4058|12070|0
XEQ|Tasiusaq Heliport|Tasiusak|GL|6019|-4481|0
XFN|Xiangyang Liuji|Xiangyang|CN|3215|11229|1
XFW|Hamburg-Finkenwerder|Hamburg|DE|5354|984|0
XGN||Xangongo|AO|-1676|1497|0
XGR|Kangiqsualujjuaq (Georges River)|Kangiqsualujjuaq|CA|5871|-6599|0
XIC|Xichang Qingshan|Xichang|CN|2799|10218|1
XIJ|Ahmed Al Jaber Air Base|Ahmed Al Jaber AB|KW|2893|4779|0
XIL||Xilinhot|CN|4392|11596|1
XIQ|Ilimanaq Heliport|Ilimanaq|GL|6908|-5111|0
XIY|Xi'an Xianyang|Xi'an|CN|3444|10876|2
XJD|Al Udeid Air Base|Ar Rayyan|QA|2512|5131|0
XJM||Mangla|PK|3305|7364|0
XKH||Xieng Khouang|LA|1945|10316|0
XKS||Kasabonika|CA|5352|-8864|1
XLB||Lac Brochet|CA|5861|-10147|0
XLS||Saint Louis|SN|1605|-1646|0
XMH||Manihi|PF|-1444|-14607|1
XMN|Xiamen Gaoqi|Xiamen|CN|2454|11813|2
XMS|Coronel E Carvajal|Macas|EC|-230|-7812|1
XMY||Yam Island|AU|-990|14277|0
XNA|Northwest Arkansas National|Fayetteville/Springdale/Rogers|US|3628|-9431|1
XNH|Ali Air Base|Nasiriyah|IQ|3094|4609|0
XNN|Xining Caojiabao|Xining|CN|3653|10204|2|Caojiabu, Caojiapu
XPK||Pukatawagan|CA|5575|-10127|0
XPL|Palmerola|Comayagua|HN|1438|-8762|2|Comayagua International, Soto Cano, Palmerola Air Base
XQP|Quepos Managua|Quepos|CR|944|-8413|1
XQU||Qualicum Beach|CA|4934|-12439|1
XRH|RAAF Base Richmond|Richmond|AU|-3360|15078|0
XRR||Ross River|CA|6197|-13242|0
XRY|Jerez|Jerez de la Frontera|ES|3674|-606|1
XSB||Sir Bani Yas|AE|2428|5258|0
XSC||South Caicos|TC|2152|-7153|1
XSI||South Indian Lake|CA|5679|-9891|0
XSP||Seletar|SG|142|10387|1
XTG||Thargomindah|AU|-2799|14381|1
XTL||Tadoule Lake|CA|5871|-9851|0
XUZ|Xuzhou Guanyin|Xuzhou|CN|3406|11756|1
XWA|Williston Basin|Williston|US|4826|-10375|1
XXX|North Pole Santa|North Pole|GL|9000|0|2|Christmas, Santa Claus
XYA||Yandina|SB|-909|15922|0
YAA||Anahim Lake|CA|5245|-12530|1
YAB||Arctic Bay|CA|7301|-8505|0
YAC||Cat Lake|CA|5173|-9182|0
YAG||Fort Frances|CA|4866|-9344|1
YAH||La Grande-4|CA|5375|-7368|0
YAI|Gral. Bernardo O´Higgins|Chillan|CL|-3658|-7203|0
YAJ|Lyall Harbour Seaplane Base|Saturna Island|CA|4880|-12318|0
YAK||Yakutat|US|5951|-13966|1
YAL||Alert Bay|CA|5058|-12692|0
YAM||Sault Ste Marie|CA|4648|-8451|1
YAO|Yaoundé Ville|Yaoundé|CM|384|1152|0
YAP|Yap|Yap Island|FM|950|13808|2
YAQ|Maple Bay Seaplane Base|Maple Bay|CA|4882|-12361|0
YAS||Yasawa Island|FJ|-1676|17754|0
YAT||Attawapiskat|CA|5293|-8243|0
YAV|Mayne Island Seaplane Base|Miners Bay|CA|4885|-12330|0
YAX|Wapekeka|Angling Lake|CA|5385|-8958|0
YAY||St. Anthony|CA|5139|-5608|1
YAZ|Tofino / Long Beach|Tofino|CA|4908|-12578|1
YBB||Kugaaruk|CA|6854|-8981|0
YBC||Baie-Comeau|CA|4913|-6820|1
YBE||Uranium City|CA|5956|-10848|0
YBF|Bamfield Seaplane Base|Bamfield|CA|4884|-12514|0
YBG|Saguenay-Bagotville|Saguenay|CA|4833|-7099|1
YBI||Black Tickle|CA|5347|-5579|0
YBK||Baker Lake|CA|6430|-9608|1
YBL||Campbell River|CA|4995|-12527|1
YBP|Yibin Wuliangye|Yibin|CN|2886|10453|1
YBQ|Telegraph Harbour Seaplane Base|Thetis Island|CA|4897|-12366|0
YBR||Brandon|CA|4991|-9995|1
YBT||Brochet|CA|5789|-10168|0
YBV||Berens River|CA|5236|-9702|0
YBW|Bedwell Harbour Seaplane Base|Bedwell Harbour|CA|4875|-12323|0
YBX|Lourdes-de-Blanc-Sablon|Blanc-Sablon|CA|5144|-5719|1
YBY||Bonnyville|CA|5430|-11074|1
YCB||Cambridge Bay|CA|6911|-10514|1
YCC||Cornwall|CA|4509|-7457|0
YCD||Nanaimo|CA|4905|-12387|1
YCE|Centralia / James T. Field Memorial Aerodrome|Huron Park|CA|4329|-8151|0
YCG|Castlegar/West Kootenay|Castlegar|CA|4930|-11763|1
YCH||Miramichi|CA|4701|-6545|0
YCK|Tommy Kochon|Colville Lake|CA|6702|-12613|0
YCL||Charlo|CA|4799|-6633|0
YCM|Niagara District|Niagara-on-the-Lake|CA|4319|-7917|1
YCN||Cochrane|CA|4911|-8101|0
YCO||Kugluktuk|CA|6782|-11514|0
YCQ||Chetwynd|CA|5569|-12163|0
YCR|Cross Lake (Charlie Sinclair Memorial)|Cross Lake|CA|5461|-9776|0
YCS||Chesterfield Inlet|CA|6335|-9073|0
YCU|Yuncheng Yanhu|Yuncheng|CN|3512|11103|2|Yuncheng Guangong Airport
YCY||Clyde River|CA|7049|-6852|0
YDA||Dawson City|CA|6404|-13913|1
YDB|Burwash|Burwash Landing|CA|6137|-13904|0
YDF||Deer Lake|CA|4921|-5740|1
YDG|Digby / Annapolis|Digby|CA|4455|-6579|0
YDL||Dease Lake|CA|5842|-13003|0
YDN|Dauphin Barker|Dauphin|CA|5110|-10005|1
YDO|Dolbeau-Saint-Felicien|Dolbeau|CA|4878|-7238|0
YDP||Nain|CA|5655|-6168|0
YDQ||Dawson Creek|CA|5574|-12018|0
YDT|Boundary Bay|Delta|CA|4907|-12301|0
YDV||Bloodvein River|CA|5178|-9669|0
YEC|Yecheon Airbase|Yecheon-ri|KR|3663|12835|0
YEG||Edmonton|CA|5331|-11358|2
YEI|Bursa Yenişehir|Bursa|TR|4026|2956|1
YEK||Arviat|CA|6109|-9407|0
YEL||Elliot Lake|CA|4635|-8256|0
YEM|Manitoulin East|Sheguiandah|CA|4584|-8186|0
YEN||Estevan|CA|4921|-10297|0
YEO|RNAS Yeovilton|Yeovil|GB|5101|-264|0
YER||Fort Severn|CA|5602|-8768|0
YES||Yasuj|IR|3070|5154|0
YET||Edson|CA|5358|-11646|0
YEV|Inuvik Mike Zubko|Inuvik|CA|6830|-13348|1
YEY|Amos/Magny|Amos|CA|4856|-7825|0
YFA||Fort Albany|CA|5220|-8170|0
YFB||Iqaluit|CA|6376|-6856|1
YFC||Fredericton|CA|4587|-6653|1
YFE||Forestville|CA|4875|-6910|0
YFH||Fort Hope|CA|5156|-8791|0
YFJ||Wekweètì|CA|6419|-11408|0
YFO||Flin Flon|CA|5468|-10168|0
YFR||Fort Resolution|CA|6118|-11369|0
YFS||Fort Simpson|CA|6176|-12124|1
YFX|St. Lewis (Fox Harbour)|St. Lewis|CA|5237|-5567|0
YGG|Ganges Seaplane Base|Salt Spring Island|CA|4885|-12350|0
YGH||Fort Good Hope|CA|6624|-12865|0
YGJ|Yonago Kitaro|Yonago|JP|3549|13324|1
YGK|Kingston Norman Rogers|Kingston|CA|4423|-7660|0
YGL||La Grande Rivière|CA|5363|-7770|1
YGM|Gimli Industrial Park|Gimli|CA|5063|-9704|0
YGN|Greenway Sound Seaplane Base|Broughton Island|CA|5084|-12678|0
YGO||Gods Lake Narrows|CA|5456|-9449|0
YGP|Michel-Pouliot Gaspé|Gaspé|CA|4877|-6448|1
YGQ|Geraldton Greenstone|Geraldton|CA|4978|-8694|0
YGR|Îles-de-la-Madeleine|Les Îles-de-la-Madeleine|CA|4743|-6178|1
YGT||Igloolik|CA|6936|-8182|0
YGV||Havre-Saint-Pierre|CA|5028|-6361|1
YGW||Kuujjuarapik|CA|5528|-7777|1
YGX||Gillam|CA|5636|-9471|0
YGZ||Grise Fiord|CA|7643|-8291|0
YHA||Port Hope Simpson|CA|5253|-5629|0
YHD||Dryden|CA|4983|-9274|0
YHF|Hearst René Fontaine|Hearst|CA|4971|-8369|0
YHG||Charlottetown|CA|5277|-5611|0
YHH|Campbell River Seaplane Base|Campbell River|CA|5005|-12525|0
YHI|Ulukhaktok Holman|Ulukhaktok|CA|7076|-11781|0
YHK||Gjoa Haven|CA|6864|-9585|0
YHM|John C. Munro Hamilton|Hamilton|CA|4317|-7993|2|Mount Hope Airport
YHN||Hornepayne|CA|4919|-8476|0
YHO||Hopedale|CA|5545|-6023|0
YHP||Poplar Hill|CA|5211|-9426|0
YHR||Chevery|CA|5047|-5964|0
YHT||Haines Junction|CA|6079|-13755|0
YHU|Montréal / Saint-Hubert Metropolitan|Montréal|CA|4552|-7342|1
YHY|Hay River / Merlyn Carter|Hay River|CA|6084|-11578|1
YHZ|Halifax / Stanfield|Halifax|CA|4488|-6351|2
YIA||Yogyakarta|ID|-791|11006|2|Kulon Progo
YIB||Atikokan|CA|4877|-9164|0
YIC|Yichun Mingyueshan|Yichun|CN|2780|11431|1
YIE|Arxan Yi'ershi|Arxan|CN|4731|11991|1
YIF|St Augustin|St-Augustin|CA|5121|-5866|1
YIG|Big Bay Seaplane Base|Stuart Island|CA|5039|-12514|0
YIH|Yichang Sanxia|Yichang|CN|3055|11148|1
YIK||Ivujivik|CA|6242|-7793|0
YIN|Ili Yining|Yining|CN|4396|8133|1
YIO||Pond Inlet|CA|7269|-7797|0
YIP|Willow Run|Detroit|US|4224|-8353|0
YIV||Island Lake|CA|5386|-9465|1
YIW|Yiwu|Jinhua|CN|2934|12003|2
YJF||Fort Liard|CA|6024|-12347|0
YJN||St Jean|CA|4529|-7328|0
YKA|Kamloops John Moose Fulton Field|Kamloops|CA|5070|-12045|1
YKD||Kincardine|CA|4420|-8161|0
YKF|Region of Waterloo|Kitchener|CA|4346|-8038|1
YKG||Kangirsuk|CA|6003|-7000|0
YKH|Yingkou Lanqi|Yingkou|CN|4054|12236|1
YKJ||Key Lake|CA|5726|-10562|0
YKL||Schefferville|CA|5481|-6681|1
YKM|Yakima Air Terminal McAllister Field|Yakima|US|4657|-12054|1
YKN|Chan Gurney|Yankton|US|4292|-9739|0
YKO|Hakkari Yüksekova|Hakkari|TR|3755|4424|1
YKQ||Waskaganish|CA|5147|-7876|0
YKS|Platon Oyunsky Yakutsk|Yakutsk|RU|6209|12977|2
YKU||Chisasibi|CA|5381|-7892|0
YKX||Kirkland Lake|CA|4821|-7998|0
YKY||Kindersley|CA|5152|-10918|0
YLC||Kimmirut|CA|6285|-6988|0
YLD||Chapleau|CA|4782|-8335|0
YLE||Whatì|CA|6313|-11725|0
YLH||Lansdowne House|CA|5220|-8793|0
YLI|Ylivieska Airfield|Ylivieska|FI|6405|2473|0
YLJ||Meadow Lake|CA|5413|-10852|0
YLK|Barrie-Lake Simcoe|Barrie|CA|4449|-7955|1
YLL||Lloydminster|CA|5331|-11007|1
YLR||Leaf Rapids|CA|5651|-9999|0
YLT||Alert|CA|8252|-6228|0
YLW||Kelowna|CA|4996|-11938|2|Okanagan
YLX|Yulin Fumian|Yulin|CN|2243|11012|1
YLY||Langley|CA|4910|-12263|0
YMA||Mayo|CA|6362|-13587|0
YME||Matane|CA|4886|-6745|0
YMF|Montague Harbour Seaplane Base|Galiano Island|CA|4889|-12339|0
YMG||Manitouwadge|CA|4908|-8586|0
YMH||Mary's Harbour|CA|5230|-5585|0
YMJ|Moose Jaw Air Vice Marshal C. M. McEwen|Moose Jaw|CA|5033|-10556|0
YML||Charlevoix|CA|4760|-7022|0
YMM||Fort McMurray|CA|5665|-11122|1
YMN||Makkovik|CA|5508|-5919|0
YMO||Moosonee|CA|5129|-8061|1
YMP||Port McNeill|CA|5057|-12703|0
YMS|Moises Benzaquen Rengifo|Yurimaguas|PE|-589|-7612|1
YMT|Chapais|Chibougamau|CA|4977|-7453|1
YMX|Montreal Mirabel|Montréal|CA|4568|-7404|1
YNA||Natashquan|CA|5019|-6179|1
YNB|Prince Abdulmohsen Bin Abdulaziz|Yanbu|SA|2414|3806|2|Yenbo, Yanbu Airport
YNC||Wemindji|CA|5301|-7883|0
YND|Ottawa / Gatineau|Ottawa|CA|4552|-7556|1
YNE||Norway House|CA|5396|-9784|0
YNG|Youngstown Warren|Youngstown|US|4126|-8068|0
YNJ|Yanji Chaoyangchuan|Yanji|CN|4288|12945|1
YNL||Points North Landing|CA|5828|-10408|1
YNM||Matagami|CA|4976|-7780|0
YNO||North Spirit Lake|CA|5249|-9297|0
YNP||Natuashish|CA|5591|-6118|0
YNS||Nemiscau|CA|5169|-7614|0
YNT|Yantai Penglai|Yantai|CN|3766|12098|2
YNY|Yangyang|Gonghang-ro|KR|3806|12867|2
YNZ|Yancheng Nanyang|Yancheng|CN|3343|12021|2
YOA||Ekati|CA|6470|-11061|0
YOC||Old Crow|CA|6757|-13984|0
YOD|CFB Cold Lake|Cold Lake|CA|5440|-11028|0
YOG||Ogoki Post|CA|5166|-8590|0
YOH||Oxford House|CA|5493|-9528|0
YOJ||High Level|CA|5862|-11717|1
YOL||Yola|NG|926|1243|1
YON||Yongphulla|BT|2726|9151|0
YOO|Oshawa Executive|Oshawa|CA|4392|-7889|0
YOP||Rainbow Lake|CA|5849|-11941|0
YOS|Owen Sound / Billy Bishop|Owen Sound|CA|4459|-8084|0
YOW|Ottawa Macdonald-Cartier|Ottawa|CA|4532|-7567|2|Uplands
YPA|Prince Albert Glass Field|Prince Albert|CA|5321|-10567|1
YPC|Paulatuk (Nora Aliqatchialuk Ruben)|Paulatuk|CA|6936|-12408|0
YPE||Peace River|CA|5623|-11745|1
YPG|Portage-la-Prairie / Southport|Portage la Prairie|CA|4990|-9827|0
YPH||Inukjuak|CA|5847|-7808|0
YPJ||Aupaluk|CA|5930|-6960|0
YPL||Pickle Lake|CA|5145|-9021|1
YPM||Pikangikum|CA|5182|-9397|0
YPN||Port-Menier|CA|4984|-6429|1
YPO||Peawanuck|CA|5499|-8544|0
YPQ||Peterborough|CA|4423|-7836|1
YPR||Prince Rupert|CA|5429|-13045|1
YPS||Port Hawkesbury|CA|4566|-6137|0
YPW||Powell River|CA|4983|-12450|1
YPX||Puvirnituq|CA|6005|-7729|1
YPY||Fort Chipewyan|CA|5877|-11112|1
YPZ||Burns Lake|CA|5438|-12595|1
YQA|Muskoka|Gravenhurst|CA|4498|-7931|1
YQB|Quebec Jean Lesage|Quebec|CA|4679|-7139|2|Quebec City
YQC||Quaqtaq|CA|6105|-6962|0
YQD||The Pas|CA|5397|-10109|1
YQF||Red Deer|CA|5218|-11389|0
YQG||Windsor|CA|4228|-8296|2
YQH||Watson Lake|CA|6012|-12882|1
YQI||Yarmouth|CA|4383|-6609|0
YQK||Kenora|CA|4979|-9436|1
YQL|Lethbridge County|Lethbridge|CA|4963|-11280|1
YQM|Greater Moncton Roméo LeBlanc|Moncton|CA|4611|-6468|1
YQN||Nakina|CA|5018|-8670|1
YQQ|Comox Valley|Comox|CA|4971|-12489|1
YQR||Regina|CA|5043|-10466|1
YQS||St Thomas|CA|4277|-8111|0
YQT||Thunder Bay|CA|4837|-8932|1
YQU||Grande Prairie|CA|5518|-11889|1
YQV||Yorkton|CA|5126|-10246|0
YQW||North Battleford|CA|5277|-10824|0
YQX||Gander|CA|4894|-5457|1
YQY|Sydney / J.A. Douglas McCurdy|Sydney|CA|4616|-6005|1
YQZ||Quesnel|CA|5303|-12251|1
YRA|Rae Lakes|Gamètì|CA|6412|-11731|0
YRB||Resolute Bay|CA|7472|-9497|1
YRF||Cartwright|CA|5368|-5704|0
YRG||Rigolet|CA|5418|-5846|0
YRI||Rivière-du-Loup|CA|4776|-6958|0
YRJ||Roberval|CA|4852|-7227|1
YRL||Red Lake|CA|5107|-9379|1
YRO|Ottawa / Rockcliffe|Ottawa|CA|4546|-7564|0
YRQ||Trois-Rivières|CA|4635|-7268|0
YRS||Red Sucker Lake|CA|5417|-9356|0
YRT||Rankin Inlet|CA|6281|-9212|1
YRV||Revelstoke|CA|5096|-11818|0
YSB||Sudbury|CA|4662|-8080|1
YSC||Sherbrooke|CA|4544|-7169|0
YSF||Stony Rapids|CA|5925|-10584|1
YSG||Lutselk'e|CA|6242|-11068|0
YSH|Smiths Falls-Montague (Russ Beach)|Smiths Falls|CA|4495|-7594|0
YSJ||Saint John|CA|4532|-6589|1
YSK||Sanikiluaq|CA|5654|-7925|0
YSL||Saint-Léonard|CA|4716|-6784|0
YSM||Fort Smith|CA|6002|-11196|1
YSN|Shuswap|Salmon Arm|CA|5068|-11923|0
YSO||Postville|CA|5491|-5979|0
YSP||Marathon|CA|4876|-8634|0
YSQ|Songyuan Chaganhu|Qian Gorlos Mongol Autonomous County|CN|4493|12455|1
YST||St. Theresa Point|CA|5385|-9485|0
YSU|Summerside|Slemon Park|CA|4644|-6383|0
YSY|Sachs Harbour (David Nasogaluak Jr. Saaryuaq)|Sachs Harbour|CA|7199|-12524|0
YTA||Pembroke|CA|4586|-7725|0
YTD||Thicket Portage|CA|5532|-9771|0
YTE||Cape Dorset|CA|6423|-7653|0
YTF||Alma|CA|4851|-7164|0
YTG|Sullivan Bay Seaplane Base|Sullivan Bay|CA|5089|-12683|0
YTH||Thompson|CA|5580|-9786|1
YTL||Big Trout Lake|CA|5382|-8990|0
YTM|Mont-Tremblant|La Macaza|CA|4641|-7478|0
YTP|Tofino Harbour Seaplane Base|Tofino|CA|4916|-12591|0
YTQ||Tasiujaq|CA|5867|-6996|0
YTR|CFB Trenton|Trenton|CA|4412|-7753|0
YTS|Timmins/Victor M. Power|Timmins|CA|4857|-8138|1
YTW|Yutian Wanfang|Hotan|CN|3681|8178|0
YTY|Yangzhou Taizhou|Yangzhou|CN|3256|11972|1
YTZ|Billy Bishop Toronto City|Toronto|CA|4363|-7940|1
YUA|Yuanmou Air Base|Chuxiong|CN|2574|10188|0
YUD||Umiujaq|CA|5654|-7652|0
YUL|Montreal / Pierre Elliott Trudeau|Montréal|CA|4547|-7374|2|Dorval Airport
YUM||Yuma|US|3265|-11461|1
YUS|Yushu Batang|Yushu|CN|3284|9704|1
YUT|Naujaat|Repulse Bay|CA|6652|-8623|0
YUX|Hall Beach|Sanirajak|CA|6878|-8124|1
YUY|Rouyn Noranda|Rouyn-Noranda|CA|4821|-7884|1
YVB||Bonaventure|CA|4807|-6546|1
YVC||La Ronge|CA|5515|-10526|1
YVE||Vernon|CA|5025|-11933|0
YVM||Qikiqtarjuaq|CA|6755|-6403|0
YVO||Val-d'Or|CA|4805|-7778|1
YVP||Kuujjuaq|CA|5810|-6843|1
YVQ||Norman Wells|CA|6528|-12680|1
YVR||Vancouver|CA|4919|-12318|2
YVV||Wiarton|CA|4475|-8111|1
YVZ||Deer Lake|CA|5266|-9406|0
YWB|Kangiqsujuaq (Wakeham Bay)|Kangiqsujuaq|CA|6159|-7193|0
YWG|Winnipeg / James Armstrong Richardson|Winnipeg|CA|4991|-9724|2|CFB Winnipeg
YWH|Victoria Harbour Seaplane Base|Victoria|CA|4842|-12337|0
YWJ||Déline|CA|6521|-12344|0
YWK||Wabush|CA|5292|-6686|1
YWL||Williams Lake|CA|5218|-12205|1
YWM||Williams Harbour|CA|5257|-5578|0
YWP||Webequie|CA|5296|-8737|0
YWS|Whistler/Green Lake Water Aerodrome|Whistler|CA|5014|-12295|0
YWY||Wrigley|CA|6321|-12344|0
YXC|Cranbrook/Canadian Rockies|Cranbrook|CA|4961|-11578|1
YXE|Saskatoon John G. Diefenbaker|Saskatoon|CA|5217|-10670|2
YXH||Medicine Hat|CA|5002|-11072|1
YXJ|Fort St John / North Peace|Fort St. John|CA|5624|-12074|1
YXK||Rimouski|CA|4848|-6850|0
YXL||Sioux Lookout|CA|5011|-9191|1
YXN||Whale Cove|CA|6224|-9260|0
YXP||Pangnirtung|CA|6614|-6571|0
YXQ||Beaver Creek|CA|6241|-14087|0
YXR|Earlton (Timiskaming Regional)|Earlton|CA|4770|-7985|0
YXS|Prince George (International)|Prince George|CA|5388|-12267|1
YXT|Northwest|Terrace|CA|5447|-12858|1
YXU||London|CA|4303|-8115|1
YXX||Abbotsford|CA|4903|-12236|1
YXY|Whitehorse / Erik Nielsen|Whitehorse|CA|6071|-13507|1
YXZ||Wawa|CA|4797|-8479|0
YYA|Yueyang Sanhe|Yueyang|CN|2931|11328|1
YYB|North Bay Jack Garland|North Bay|CA|4636|-7942|1
YYC||Calgary|CA|5112|-11401|2|McCall Field
YYD||Smithers|CA|5482|-12718|1
YYE||Fort Nelson|CA|5884|-12260|1
YYF||Penticton|CA|4946|-11960|1
YYG||Charlottetown|CA|4629|-6313|1
YYH||Taloyoak|CA|6955|-9358|0
YYJ||Victoria|CA|4865|-12343|2
YYL||Lynn Lake|CA|5686|-10108|1
YYN||Swift Current|CA|5029|-10769|0
YYQ||Churchill|CA|5874|-9407|1
YYR||Goose Bay|CA|5332|-6043|1
YYT||St. John's|CA|4762|-5275|2
YYU||Kapuskasing|CA|4941|-8247|0
YYW||Armstrong|CA|5029|-8891|0
YYY|Mont Joli|Mont-Joli|CA|4861|-6821|1
YYZ|Toronto Pearson|Toronto|CA|4368|-7963|2|Malton
YZA|Cache Creek-Ashcroft|Cache Creek|CA|5078|-12132|0
YZE|Gore Bay Manitoulin|Gore Bay|CA|4589|-8257|0
YZF||Yellowknife|CA|6246|-11444|1
YZG||Salluit|CA|6218|-7567|0
YZH||Slave Lake|CA|5529|-11478|0
YZP||Sandspit|CA|5325|-13181|1
YZR|Chris Hadfield|Sarnia|CA|4300|-8231|0
YZS||Coral Harbour|CA|6419|-8336|1
YZT||Port Hardy|CA|5068|-12737|1
YZU||Whitecourt|CA|5414|-11579|1
YZV||Sept-Îles|CA|5022|-6627|1
YZW||Teslin|CA|6017|-13274|0
YZX|CFB Greenwood|Greenwood|CA|4498|-6492|0
YZY|Zhangye Ganzhou|Zhangye|CN|3880|10068|1
YZZ||Trail|CA|4906|-11761|0
ZAD||Zadar|HR|4410|1535|2
ZAG|Zagreb Franjo Tuđman|Zagreb|HR|4574|1607|2|Pleso
ZAH||Zahedan|IR|2948|6091|2
ZAL|Pichoy|Valdivia|CL|-3965|-7309|1
ZAM||Zamboanga|PH|692|12206|2
ZAO|Cahors Lalbenque airport|Cahors|FR|4435|148|0
ZAR||Zaria|NG|1113|769|0
ZAT|Zhaotong Zhaoyang|Zhaotong|CN|2721|10369|1
ZAZ||Zaragoza|ES|4167|-104|2|Zaragoza Air Base
ZBF||Bathurst|CA|4763|-6574|1
ZBM|Bromont (Roland Désourdy)|Bromont|CA|4529|-7274|0
ZBR|Chabahar Konarak|Konarak|IR|2544|6038|1
ZCL|General Leobardo C. Ruiz|Zacatecas|MX|2289|-10269|1
ZCO|La Araucanía|Temuco|CL|-3893|-7265|2
ZDY|Delma|Delma Island|AE|2451|5234|0
ZEC||Secunda|ZA|-2652|2917|0
ZEL|Bella Bella (Campbell Island)|Bella Bella|CA|5219|-12816|1
ZEM|Eastmain River|Eastmain|CA|5223|-7852|0
ZER||Ziro|IN|2759|9383|0
ZFA||Faro|CA|6221|-13338|0
ZFD||Fond-du-Lac|CA|5933|-10718|0
ZFL|Zhaosu Tianma|Zhaosu|CN|4309|8122|0
ZFM||Fort Mcpherson|CA|6741|-13486|0
ZFN||Tulita|CA|6491|-12557|0
ZGF||Grand Forks|CA|4902|-11843|0
ZGI||Gods River|CA|5484|-9408|0
ZGS|La Romaine|Le Golfe-du-Saint-Laurent|CA|5026|-6067|0
ZGU||Gaua Island|VU|-1422|16759|0
ZHA|Zhanjiang Wuchuan|Zhanjiang|CN|2148|11059|2
ZHY|Zhongwei Shapotou|Zhongwei|CN|3757|10515|1
ZIA|Zhukovsky|Moscow|RU|5555|3815|2|Zhukovsky Air Base, Ramenskoye, Ramenskoye Airport
ZIC||Victoria|CL|-3825|-7235|0
ZIG||Ziguinchor|SN|1256|-1628|1
ZIH|Ixtapa-Zihuatanejo|Ixtapa|MX|1760|-10146|2
ZIX||Zhigansk|RU|6680|12336|1
ZJG||Jenpeg|CA|5452|-9805|0
ZJN||Swan River|CA|5212|-10124|0
ZKE||Kashechewan|CA|5228|-8168|0
ZKP||Zyryanka|RU|6575|15089|1
ZLO|Playa de Oro|Manzanillo|MX|1914|-10456|1
ZLT||La Tabatière|CA|5083|-5898|0
ZMT||Masset|CA|5403|-13212|1
ZNA|Nanaimo Harbour Water Aerodrome|Nanaimo|CA|4917|-12393|0
ZND||Zinder|NE|1378|898|1
ZNE||Newman|AU|-2342|11980|1
ZNZ|Abeid Amani Karume|Zanzibar|TZ|-622|3922|2|Zanzibar Airport, Kiembi Samaki
ZOS|Cañal Bajo Carlos Hott Siebert|Osorno|CL|-4061|-7306|1
ZPB||Sachigo Lake|CA|5389|-9220|0
ZPC|Pucón|Pucon|CL|-3929|-7192|0
ZQN||Queenstown|NZ|-4502|16875|2
ZQZ|Zhangjiakou Ningyuan|Zhangjiakou|CN|4074|11493|1
ZRH|Zürich|Zurich|CH|4746|855|2
ZRI|Stevanus Rumbewas|Serui|ID|-183|13606|0
ZRJ|Round Lake (Weagamow Lake)|Round Lake|CA|5294|-9131|0
ZSA||San Salvador|BS|2406|-7452|2|Cockburn Town Airport
ZSE|Saint-Pierre Pierrefonds|Saint-Pierre|RE|-2132|5542|2
ZSJ||Sandy Lake|CA|5306|-9334|1
ZST||Stewart|CA|5594|-12998|0
ZTB||Tête-à-la-Baleine|CA|5067|-5938|0
ZTH||Zakynthos|GR|3775|2088|2|Zakinthos
ZTM||Shamattawa|CA|5586|-9208|0
ZTR||Zhytomyr|UA|5027|2874|0
ZTU||Zaqatala|AZ|4156|4667|0
ZUC||Ignace|CA|4943|-9172|0
ZUH|Zhuhai Jinwan|Zhuhai|CN|2201|11338|2|Sanzao Airport
ZUM||Churchill Falls|CA|5356|-6411|0
ZVA||Miandrivazo|MG|-1956|4545|0
ZVK||Savannakhet|LA|1656|10476|0
ZWA||Andapa|MG|-1465|4962|0
ZWL||Wollaston Lake|CA|5811|-10317|0
ZXT||Zabrat|AZ|4049|4998|0
ZYI|Zunyi Xinzhou|Zunyi|CN|2781|10725|1
ZYL|Osmany|Sylhet|BD|2496|9186|2
ZZH|Zaozhuang Yiyun|Zaozhuang|CN|3491|11741|0
ZZU||Mzuzu|MW|-1144|3401|0
ZZV||Zanesville|US|3994|-8189|0`;
