/** Which regional pack a place takes. Written for this file from ISO 3166 codes, the usual English
 * names and rough middles of the subdivisions; the names of the packs are 3DGeo-Tiles'. */

/** The ISO 3166-1 alpha-2 codes of the countries with a pack for the whole country, by its id. */
export const nations = `
afg AF ago AO alb AL are AE arg AR arm AM aut AT aze AZ bel BE bfa BF bgd BD bgr BG bih BA blr BY bol BO
bwa BW chl CL chn CN civ CI cmr CM cod CD col CO cri CR cub CU cyp CY cze CZ dnk DK dom DO dza DZ ecu EC
egy EG est EE eth ET fin FI fji FJ fra FR geo GE gha GH grc GR gtm GT hnd HN hrv HR hti HT hun HU idn ID
ind IN irl IE irn IR irq IQ isl IS isr IL ita IT jam JM jor JO jpn JP kaz KZ ken KE kgz KG khm KH kor KR
kwt KW lao LA lbn LB lby LY lka LK ltu LT lva LV mar MA mda MD mdg MG mex MX mkd MK mli ML mlt MT mmr MM
mne ME mng MN moz MZ mwi MW mys MY nam NA nga NG nic NI nld NL nor NO npl NP omn OM pak PK pan PA per PE
phl PH png PG pol PL prt PT pry PY qat QA rou RO rus RU rwa RW sau SA sdn SD sen SN sgp SG slb SB slv SV
srb RS svk SK svn SI swe SE tha TH tjk TJ ton TO tun TN tur TR twn TW tza TZ uga UG ukr UA ury UY
uzb UZ ven VE vnm VN vut VU wsm WS yem YE zaf ZA zmb ZM zwe ZW`;

/** Regions of countries that also have a national pack, and territories with a country code of their
 * own: pack id, then subdivisions. */
export const regions = `
chn-north CN BJ HA HE NM SD SX TJ; chn-north-east CN HL JL LN; chn-north-west CN GS NX QH SN XJ;
chn-south-coast CN FJ GD GX HI HK MO; chn-south-west CN CQ GZ SC YN; chn-tibet CN XZ;
chn-yangtze CN AH HB HN JS JX SH ZJ;
fra-auvergne-rhone-alpes FR ARA; fra-brittany FR BRE; fra-grand-est FR GES; fra-hauts-de-france FR HDF;
fra-ile-de-france FR IDF; fra-normandy FR NOR; fra-nouvelle-aquitaine FR NAQ; fra-occitanie FR OCC;
fra-provence FR PAC;
grc-south-aegean GR L;
ind-central IN CG CT MP; ind-east IN AN JH OD OR WB; ind-gangetic IN BR UP; ind-himalaya IN HP JK LA UK UT;
ind-north IN CH DL HR PB RJ; ind-north-east IN AR AS ML MN MZ NL SK TR;
ind-south IN AP GA KA KL LD PY TN TS TG; ind-west IN DH GJ MH;
ita-adriatic-centre IT 57 65 67; ita-apulia IT 75; ita-calabria-basilicata IT 77 78; ita-campania IT 72;
ita-emilia-romagna IT 45; ita-lazio IT 62; ita-liguria IT 42; ita-lombardy IT 25;
ita-piedmont-aosta IT 21 23; ita-sardinia IT 88; ita-sicily IT 82; ita-trentino-alto-adige IT 32;
ita-tuscany-umbria IT 52 55; ita-veneto-friuli IT 34 36;
jpn-chubu JP 15 16 17 18 19 20 21 22 23; jpn-chugoku-shikoku JP 31 32 33 34 35 36 37 38 39;
jpn-hokkaido JP 01; jpn-kanto JP 08 09 10 11 12 13 14; jpn-kinki JP 24 25 26 27 28 29 30;
jpn-kyushu JP 40 41 42 43 44 45 46; jpn-okinawa JP 47; jpn-tohoku JP 02 03 04 05 06 07;
mex-centre MX HID MOR PUE TLA; mex-gulf MX TAB VER;
mex-north MX BCN BCS CHH COA DUR NLE SIN SON TAM; mex-south-pacific MX CHP GRO OAX;
mex-valley-of-mexico MX CMX DIF MEX; mex-west-bajio MX AGU COL GUA JAL MIC NAY QUE SLP ZAC;
mex-yucatan MX CAM ROO YUC;
tur-aegean TR 03 09 20 35 43 45 48 64; tur-central-anatolia TR 06 38 40 42 50 51 58 66 68 70 71;
tur-east-anatolia TR 04 12 13 23 24 25 30 36 44 49 62 65 69 75 76; tur-east-black-sea TR 08 28 29 52 53 61;
tur-istanbul TR 34; tur-marmara TR 10 11 14 16 17 22 26 39 41 54 59 77 81;
tur-mediterranean TR 01 07 15 31 32 33 46 80; tur-southeast TR 02 21 27 47 56 63 72 73 79;
tur-west-black-sea TR 05 18 19 37 55 57 60 67 74 78`;

/** The ten countries without a national pack: pack id, then each subdivision's code, name and rough
 * middle (degrees east, north), so that a code, a name or a point finds the region. */
export const middles = `
aus-new-south-wales AU NSW New South Wales 147 -32.5, ACT Australian Capital Territory 149.1 -35.5
aus-queensland AU QLD Queensland 145 -22.5
aus-south-australia AU SA South Australia 136 -31.5
aus-tasmania AU TAS Tasmania 146.6 -42
aus-tropical-north AU NT Northern Territory 133.5 -17
aus-victoria AU VIC Victoria 144.6 -36.9
aus-western-australia AU WA Western Australia 121 -26.5
bra-amazon-north BR AC Acre -70 -9, AM Amazonas -64.5 -4.5, AP Amapa -52 1.5, PA Para -52.5 -4, RO Rondonia -63 -11, RR Roraima -61.3 2
bra-centre-west BR GO Goias -49.6 -16, MS Mato Grosso do Sul -54.8 -20.5, MT Mato Grosso -56 -13, TO Tocantins -48.3 -10.2
bra-federal-district BR DF Federal District -47.8 -15.8
bra-northeast BR AL Alagoas -36.6 -9.6, BA Bahia -41.7 -12.5, CE Ceara -39.5 -5.2, MA Maranhao -45.3 -5.2, PB Paraiba -36.8 -7.1, PE Pernambuco -37.9 -8.4, PI Piaui -42.8 -7.7, RN Rio Grande do Norte -36.5 -5.8, SE Sergipe -37.4 -10.6
bra-south BR PR Parana -51.6 -24.6, RS Rio Grande do Sul -53.2 -29.8, SC Santa Catarina -50.5 -27.2
bra-southeast BR ES Espirito Santo -40.6 -19.6, MG Minas Gerais -44.6 -18.5, RJ Rio de Janeiro -42.7 -22.3, SP Sao Paulo -48.5 -22.2
can-atlantic CA NB New Brunswick -66.4 46.5, NL Newfoundland and Labrador -57 50, NS Nova Scotia -63.2 45.1, PE Prince Edward Island -63.2 46.4
can-british-columbia CA BC British Columbia -123.5 51.5
can-north CA NT Northwest Territories -119 65, NU Nunavut -90 67, YT Yukon -135.5 63.5
can-ontario CA ON Ontario -81 45.5
can-prairies CA AB Alberta -114.5 53.5, MB Manitoba -98 51.5, SK Saskatchewan -106 52.5
can-quebec CA QC Quebec -72 47.5
che-graubunden CH GR Graubunden 9.6 46.65
che-jura CH JU Jura 7.15 47.35, NE Neuchatel 6.8 47
che-mittelland CH AG Aargau 8.15 47.4, BE Bern 7.6 46.85, BL Basel-Landschaft 7.7 47.45, BS Basel-Stadt 7.6 47.56, FR Fribourg 7.1 46.7, LU Lucerne 8.1 47.07, SG St. Gallen 9.25 47.25, SH Schaffhausen 8.6 47.7, SO Solothurn 7.6 47.3, TG Thurgau 9.1 47.57, ZG Zug 8.53 47.16, ZH Zurich 8.65 47.4
che-prealps CH AI Appenzell Innerrhoden 9.4 47.3, AR Appenzell Ausserrhoden 9.35 47.37, GL Glarus 9.07 47, NW Nidwalden 8.4 46.93, OW Obwalden 8.25 46.86, SZ Schwyz 8.75 47.06, UR Uri 8.63 46.77
che-romandie CH GE Geneva 6.13 46.22, VD Vaud 6.55 46.6
che-ticino CH TI Ticino 8.8 46.3
che-valais CH VS Valais 7.6 46.2
deu-bavaria DE BY Bavaria 11.4 48.9
deu-berlin DE BE Berlin 13.4 52.5
deu-central-west DE HE Hesse 9 50.6, RP Rhineland-Palatinate 7.45 49.9, SL Saarland 6.95 49.4
deu-east DE BB Brandenburg 13.4 52.1, SN Saxony 13.4 51.05, ST Saxony-Anhalt 11.7 52, TH Thuringia 11 50.9
deu-north DE HB Bremen 8.8 53.1, HH Hamburg 10 53.55, MV Mecklenburg-Western Pomerania 12.5 53.75, NI Lower Saxony 9.1 52.75, SH Schleswig-Holstein 9.8 54.2
deu-rhine-ruhr DE NW North Rhine-Westphalia 7.6 51.45
deu-southwest DE BW Baden-Wurttemberg 9 48.55
esp-andalusia ES AN Andalusia -4.7 37.4, CE Ceuta -5.3 35.9, ML Melilla -2.95 35.3
esp-canaries ES CN Canary Islands -15.7 28.3
esp-cantabrian-north ES AS Asturias -5.9 43.3, CB Cantabria -4 43.2, NC Navarre -1.65 42.7, PV Basque Country -2.6 43.05
esp-galicia ES GA Galicia -7.9 42.75
esp-interior-north ES AR Aragon -0.7 41.5, CL Castile and Leon -4.7 41.75, RI La Rioja -2.5 42.3
esp-interior-south ES CM Castilla-La Mancha -3 39.4, EX Extremadura -6.15 39.2
esp-madrid ES MD Madrid -3.7 40.45
esp-mediterranean ES CT Catalonia 1.6 41.7, IB Balearic Islands 2.9 39.6, MC Murcia -1.4 38, VC Valencia -0.55 39.3
gbr-london GB LND London -0.1 51.5
gbr-midlands GB  Midlands -1.9 52.7,  East Midlands -0.9 52.9,  West Midlands -2.3 52.4
gbr-northern-england GB  North East England -1.7 54.9,  North West England -2.7 53.9,  Yorkshire and the Humber -1.3 53.8
gbr-northern-ireland GB NIR Northern Ireland -6.7 54.6
gbr-scotland GB SCT Scotland -4 56.4
gbr-south-east-east GB  South East England -0.7 51.2,  East of England 0.5 52.25,  Kent 0.8 51.2,  Berkshire -1.1 51.45
gbr-south-west GB  South West England -3.4 50.8,  Gloucestershire -2.2 51.6
gbr-wales GB WLS Wales -3.8 52.3
lux-capital LU LU Luxembourg 6.13 49.61
lux-gutland-eislek LU CA Capellen 5.95 49.65, CL Clervaux 6 50.07, DI Diekirch 6.15 49.87, EC Echternach 6.4 49.8, GR Grevenmacher 6.4 49.68, ME Mersch 6.1 49.75, RD Redange 5.9 49.77, RM Remich 6.35 49.55, VD Vianden 6.2 49.93, WI Wiltz 5.93 49.97
lux-minett LU ES Esch-sur-Alzette 5.98 49.5
nzl-auckland NZ AUK Auckland 174.75 -36.85
nzl-canterbury NZ CAN Canterbury 171.8 -43.6
nzl-otago-southland NZ OTA Otago 169.7 -45.3, STL Southland 168.2 -46
nzl-provincial-north NZ BOP Bay of Plenty 176.7 -38, CIT Chatham Islands -176.5 -44, GIS Gisborne 177.9 -38.4, HKB Hawke's Bay 176.7 -39.4, MBH Marlborough 173.7 -41.7, MWT Manawatu-Whanganui 175.5 -39.8, NSN Nelson 173.3 -41.25, NTL Northland 173.9 -35.5, TAS Tasman 172.7 -41.4, TKI Taranaki 174.4 -39.3, WKO Waikato 175.4 -37.9
nzl-wellington NZ WGN Wellington 175.2 -41.15
nzl-west-coast NZ WTC West Coast 170.8 -42.9
usa-alaska US AK Alaska -152 64
usa-california US CA California -119.8 36.8
usa-florida US FL Florida -82 28
usa-hawaii US HI Hawaii -157 20.7
usa-mid-atlantic US DC District of Columbia -77 38.9, DE Delaware -75.5 39, MD Maryland -76.8 39.2, NJ New Jersey -74.6 40.2, NY New York -75 42.5, PA Pennsylvania -77.5 40.9
usa-midwest US IA Iowa -93.5 42, IL Illinois -89 40.4, IN Indiana -86.2 40, KS Kansas -98 38.6, MI Michigan -84.8 43.5, MN Minnesota -94.5 46, MO Missouri -92.5 38.4, ND North Dakota -100 47.5, NE Nebraska -99 41.4, OH Ohio -82.8 40.4, SD South Dakota -100 44.4, WI Wisconsin -89.7 44.3
usa-mountain-west US CO Colorado -105.5 39, ID Idaho -114.5 44, MT Montana -109.5 47, UT Utah -111.7 39.4, WY Wyoming -107.5 43
usa-new-england US CT Connecticut -72.7 41.6, MA Massachusetts -71.8 42.3, ME Maine -69.2 45.2, NH New Hampshire -71.6 43.6, RI Rhode Island -71.5 41.65, VT Vermont -72.7 44
usa-pacific-northwest US OR Oregon -120.8 44, WA Washington -120.8 47.4
usa-south-central US AR Arkansas -92.4 34.8, LA Louisiana -92 31, OK Oklahoma -97.4 35.5, TX Texas -98.5 31.2
usa-southeast US AL Alabama -86.8 32.8, GA Georgia -83.4 32.7, KY Kentucky -85.3 37.5, MS Mississippi -89.7 32.7, NC North Carolina -79.4 35.5, SC South Carolina -80.9 33.9, TN Tennessee -86.4 35.8, VA Virginia -78.5 37.5, WV West Virginia -80.6 38.6
usa-southwest US AZ Arizona -111.8 34, NM New Mexico -106.1 34.4, NV Nevada -116 38.5`;
