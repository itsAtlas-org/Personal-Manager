// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whose flight it was, by the letters a flight number begins with. Written by hand: the airlines people are
// likeliest to have flown with, a few of them gone. An airline that isn't here goes by its letters.

/** A line is the code and the name. An airline that flies under several codes has a line for each. A code that
 *  went from one airline to another has both names: the flight may be from either's years. */
const AIRLINES = `
0B Blue Air
2J Air Burkina
3K Jetstar
3L Air Arabia
3O Air Arabia
3U Sichuan Airlines
4O Interjet
4U Germanwings
4Y Discover Airlines
4Z Airlink
5F FLYONE
5J Cebu Pacific
5T Canadian North
5W Wizz Air
6E IndiGo
6H Israir
6J Solaseed Air
7C Jeju Air
7G StarFlyer
8M Myanmar Airways International
8U Afriqiyah Airways
9C Spring Airlines
9K Cape Air
9W Jet Airways
A3 Aegean Airlines
A5 HOP!
A9 Georgian Airways
AA American Airlines
AB Air Berlin
AC Air Canada
AD Azul
AF Air France
AH Air Algérie
AI Air India
AK AirAsia
AM Aeroméxico
AR Aerolíneas Argentinas
AS Alaska Airlines
AT Royal Air Maroc
AV Avianca
AY Finnair
AZ ITA Airways or Alitalia
B2 Belavia
B6 JetBlue
BA British Airways
BC Skymark Airlines
BD bmi
BE Flybe
BF French bee
BG Biman Bangladesh Airlines
BI Royal Brunei Airlines
BJ Nouvelair
BL Pacific Airlines
BP Air Botswana
BR EVA Air
BS US-Bangla Airlines
BT airBaltic
BW Caribbean Airlines
BX Air Busan
BY TUI Airways or Thomson Airways
CA Air China
CG PNG Air
CI China Airlines
CL Lufthansa CityLine
CM Copa Airlines
CO Continental Airlines
CU Cubana
CX Cathay Pacific
CY Cyprus Airways
CZ China Southern Airlines
D7 AirAsia X
D8 Norwegian
DD Nok Air
DE Condor
DI Norwegian
DL Delta Air Lines
DP Pobeda
DS easyJet
DT TAAG Angola Airlines
DX DAT
DY Norwegian
E5 Air Arabia
EC easyJet
EI Aer Lingus
EJU easyJet
EK Emirates
EN Air Dolomiti
ET Ethiopian Airlines
EW Eurowings
EY Etihad Airways
EZS easyJet
EZY easyJet
F3 flyadeal
F8 Flair Airlines
F9 Frontier Airlines
FA FlySafair
FB Bulgaria Air
FD Thai AirAsia
FI Icelandair
FJ Fiji Airways
FL AirTran Airways
FM Shanghai Airlines
FR Ryanair
FY Firefly
FZ flydubai
G3 Gol
G4 Allegiant Air
G8 Go First
G9 Air Arabia
GA Garuda Indonesia
GE TransAsia Airways
GF Gulf Air
GK Jetstar Japan
GL Air Greenland
GM Chair Airlines
GQ SKY express
GR Aurigny
H2 SKY Airline
HA Hawaiian Airlines
HC Air Senegal
HD Air Do
HF Air Côte d'Ivoire
HG Niki
HM Air Seychelles
HO Juneyao Air
HU Hainan Airlines
HV Transavia
HX Hong Kong Airlines
HY Uzbekistan Airways
I2 Iberia Express
IA Iraqi Airways
IB Iberia
IE Solomon Airlines
IG Air Italy or Meridiana
IR Iran Air
IT Tigerair Taiwan or Kingfisher Airlines
IX Air India Express
IY Yemenia
IZ Arkia
J2 Azerbaijan Airlines
J9 Jazeera Airways
JA JetSMART
JD Beijing Capital Airlines
JJ LATAM Airlines
JL Japan Airlines
JP Adria Airways
JQ Jetstar
JT Lion Air
JU Air Serbia
JX Starlux Airlines
KA Cathay Dragon
KB Drukair
KC Air Astana
KE Korean Air
KF Air Belgium
KL KLM
KM KM Malta Airlines or Air Malta
KP ASKY
KQ Kenya Airways
KU Kuwait Airways
KX Cayman Airways
LA LATAM Airlines
LG Luxair
LH Lufthansa
LJ Jin Air
LM Loganair
LO LOT Polish Airlines
LS Jet2
LX Swiss
LY El Al
MA Malév
MD Madagascar Airlines
ME Middle East Airlines
MF Xiamen Airlines
MH Malaysia Airlines
MK Air Mauritius
MM Peach
MN Kulula
MS EgyptAir
MT Thomas Cook Airlines
MU China Eastern Airlines
MX Breeze Airways
N0 Norse Atlantic Airways
NF Air Vanuatu
NH ANA
NK Spirit Airlines
NO Neos
NT Binter Canarias
NW Northwest Airlines
NX Air Macau
NZ Air New Zealand
OA Olympic Air
OB Boliviana de Aviación
OD Batik Air Malaysia
OK Czech Airlines
OM MIAT Mongolian Airlines
OR TUI fly
OS Austrian Airlines
OU Croatia Airlines
OV SalamAir
OZ Asiana Airlines
P4 Air Peace
P5 Wingo
PC Pegasus Airlines
PD Porter Airlines
PG Bangkok Airways
PK Pakistan International Airlines
PR Philippine Airlines
PS Ukraine International Airlines
PW Precision Air
PX Air Niugini
PY Surinam Airways
Q2 Maldivian
QF Qantas
QG Citilink
QP Akasa Air
QR Qatar Airways
QS Smartwings
QV Lao Airlines
QZ Indonesia AirAsia
RA Nepal Airlines
RC Atlantic Airways
RJ Royal Jordanian
RK Ryanair
RO TAROM
S4 Azores Airlines
S7 S7 Airlines
SA South African Airways
SB Aircalin
SC Shandong Airlines
SG SpiceJet
SK SAS
SL Thai Lion Air
SM Air Cairo
SN Brussels Airlines
SQ Singapore Airlines
SS Corsair
SU Aeroflot
SV Saudia
SY Sun Country Airlines
T3 Eastern Airways
TB TUI fly
TC Air Tanzania
TG Thai Airways
TK Turkish Airlines
TM LAM Mozambique Airlines
TN Air Tahiti Nui
TO Transavia
TP TAP Air Portugal
TR Scoot
TS Air Transat
TU Tunisair
TW T'way Air or Trinity Airways
TX Air Caraïbes
U2 easyJet
U4 Buddha Air
U6 Ural Airlines
UA United Airlines
UK Vistara
UL SriLankan Airlines
UO HK Express
UP Bahamasair
US US Airways
UT UTair
UU Air Austral
UX Air Europa
V7 Volotea
VA Virgin Australia
VB VivaAerobus
VF AJet
VJ VietJet Air
VL Lufthansa City Airlines
VN Vietnam Airlines
VS Virgin Atlantic
VT Air Tahiti
VX Virgin America
VY Vueling
VZ Thai VietJet Air
W3 Arik Air
W4 Wizz Air
W5 Mahan Air
W6 Wizz Air
W9 Wizz Air
WB RwandAir
WE Thai Smile
WF Widerøe
WG Sunwing Airlines
WK Edelweiss Air
WM Winair
WN Southwest Airlines
WS WestJet
WW WOW air or bmibaby
WY Oman Air
X3 TUI fly
XC Corendon Airlines
XK Air Corsica
XP Avelo Airlines
XQ SunExpress
XY flynas
Y4 Volaris
YP Air Premia
Z2 Philippines AirAsia
ZB Monarch or Air Albania
ZG ZIPAIR
ZH Shenzhen Airlines
ZL Rex
`;

let names: ReadonlyMap<string, string> | null = null;

/** Every code the mod knows, with its airline. */
export function airlines(): ReadonlyMap<string, string> {
  names ??= new Map(
    AIRLINES.trim()
      .split("\n")
      .map((line) => {
        const end = line.indexOf(" ");
        return [line.slice(0, end), line.slice(end + 1)];
      }),
  );
  return names;
}

// Two characters, at least one of them a letter, or three letters; then the number. A second number after it,
// "BA117/AA100", is the same flight sold by another airline.
const NUMBER = /^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])[0-9]{1,4}[A-Z]?(?![A-Z0-9])/u;

/** "British Airways" for "BA 117", the letters where the mod doesn't know them, and null where the number has
 *  none. */
export function airlineOf(number: string): string | null {
  const code = NUMBER.exec(number.toUpperCase().replace(/[\s-]+/gu, ""))?.[1];
  return code === undefined ? null : (airlines().get(code) ?? code);
}
