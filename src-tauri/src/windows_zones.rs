// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Windows' names for time zones ("W. Europe Standard Time"), which Microsoft's calendars use, and the
//! IANA zones each covers.
//!
//! One Windows zone stands for many IANA ones, so the way back is a choice: this computer's own zone
//! when it is among them, else the one CLDR gives for the whole zone. [`settled`] is a zone after that
//! round trip: what Outlook will say about an event saved in it.
//!
//! The table is CLDR's `windowsZones.xml`, each zone with the other names `bcp47/timezone.xml` gives
//! it (Asia/Kolkata and Asia/Calcutta). Data Copyright (C) 1991-2026 Unicode, Inc., under the Unicode
//! License V3 (<https://www.unicode.org/license.txt>).

use chrono_tz::Tz;

/// Each Windows zone and the IANA zones it covers, the one it means anywhere first.
const ZONES: &[(&str, &str)] = &[
    ("Dateline Standard Time", "Etc/GMT+12"),
    (
        "UTC-11",
        "Etc/GMT+11 Pacific/Pago_Pago Pacific/Samoa US/Samoa Pacific/Niue Pacific/Midway",
    ),
    (
        "Aleutian Standard Time",
        "America/Adak America/Atka US/Aleutian",
    ),
    (
        "Hawaiian Standard Time",
        "Pacific/Honolulu US/Hawaii Pacific/Johnston HST Pacific/Rarotonga Pacific/Tahiti \
         Etc/GMT+10",
    ),
    ("Marquesas Standard Time", "Pacific/Marquesas"),
    (
        "Alaskan Standard Time",
        "America/Anchorage US/Alaska America/Juneau America/Metlakatla America/Nome \
         America/Sitka America/Yakutat",
    ),
    ("UTC-09", "Etc/GMT+9 Pacific/Gambier"),
    (
        "Pacific Standard Time (Mexico)",
        "America/Tijuana America/Ensenada Mexico/BajaNorte America/Santa_Isabel",
    ),
    ("UTC-08", "Etc/GMT+8 Pacific/Pitcairn"),
    ("Pacific Standard Time", "America/Los_Angeles US/Pacific"),
    (
        "US Mountain Standard Time",
        "America/Phoenix US/Arizona MST America/Creston America/Dawson_Creek America/Fort_Nelson \
         America/Hermosillo Etc/GMT+7",
    ),
    (
        "Mountain Standard Time (Mexico)",
        "America/Mazatlan Mexico/BajaSur",
    ),
    (
        "Mountain Standard Time",
        "America/Denver America/Shiprock Navajo US/Mountain America/Cambridge_Bay \
         America/Ciudad_Juarez America/Boise",
    ),
    (
        "British Columbia Standard Time",
        "America/Vancouver Canada/Pacific",
    ),
    (
        "Yukon Standard Time",
        "America/Whitehorse Canada/Yukon America/Dawson",
    ),
    (
        "Alberta Standard Time",
        "America/Edmonton Canada/Mountain America/Yellowknife America/Inuvik",
    ),
    (
        "Central America Standard Time",
        "America/Guatemala America/Belize America/Costa_Rica Pacific/Galapagos \
         America/Tegucigalpa America/Managua America/El_Salvador Etc/GMT+6",
    ),
    (
        "Central Standard Time",
        "America/Chicago US/Central America/Rankin_Inlet America/Resolute America/Matamoros \
         America/Ojinaga America/Indiana/Knox America/Knox_IN US/Indiana-Starke \
         America/Indiana/Tell_City America/Menominee America/North_Dakota/Beulah \
         America/North_Dakota/Center America/North_Dakota/New_Salem",
    ),
    (
        "Easter Island Standard Time",
        "Pacific/Easter Chile/EasterIsland",
    ),
    (
        "Central Standard Time (Mexico)",
        "America/Mexico_City Mexico/General America/Bahia_Banderas America/Merida \
         America/Monterrey America/Chihuahua",
    ),
    (
        "Canada Central Standard Time",
        "America/Regina Canada/Saskatchewan America/Swift_Current",
    ),
    (
        "Manitoba Standard Time",
        "America/Winnipeg Canada/Central America/Rainy_River",
    ),
    (
        "SA Pacific Standard Time",
        "America/Bogota America/Rio_Branco America/Porto_Acre Brazil/Acre America/Eirunepe \
         America/Atikokan America/Coral_Harbour America/Guayaquil America/Jamaica Jamaica \
         America/Cayman America/Panama EST America/Lima Etc/GMT+5",
    ),
    ("Eastern Standard Time (Mexico)", "America/Cancun"),
    (
        "Eastern Standard Time",
        "America/New_York US/Eastern America/Nassau America/Toronto America/Montreal \
         Canada/Eastern America/Nipigon America/Thunder_Bay America/Iqaluit America/Pangnirtung \
         America/Detroit US/Michigan America/Indiana/Petersburg America/Indiana/Vincennes \
         America/Indiana/Winamac America/Kentucky/Monticello America/Kentucky/Louisville \
         America/Louisville",
    ),
    ("Haiti Standard Time", "America/Port-au-Prince"),
    ("Cuba Standard Time", "America/Havana Cuba"),
    (
        "US Eastern Standard Time",
        "America/Indiana/Indianapolis America/Indianapolis America/Fort_Wayne US/East-Indiana \
         America/Indiana/Marengo America/Indiana/Vevay",
    ),
    ("Turks And Caicos Standard Time", "America/Grand_Turk"),
    ("Paraguay Standard Time", "America/Asuncion"),
    (
        "Atlantic Standard Time",
        "America/Halifax Canada/Atlantic Atlantic/Bermuda America/Glace_Bay America/Goose_Bay \
         America/Moncton America/Thule",
    ),
    ("Venezuela Standard Time", "America/Caracas"),
    (
        "Central Brazilian Standard Time",
        "America/Cuiaba America/Campo_Grande",
    ),
    (
        "SA Western Standard Time",
        "America/La_Paz America/Antigua America/Anguilla America/Aruba America/Barbados \
         America/St_Barthelemy America/Kralendijk America/Manaus Brazil/West America/Boa_Vista \
         America/Porto_Velho America/Blanc-Sablon America/Curacao America/Dominica \
         America/Santo_Domingo America/Grenada America/Guadeloupe America/Guyana \
         America/St_Kitts America/St_Lucia America/Marigot America/Martinique America/Montserrat \
         America/Puerto_Rico America/Lower_Princes America/Port_of_Spain America/St_Vincent \
         America/Tortola America/St_Thomas America/Virgin Etc/GMT+4",
    ),
    (
        "Pacific SA Standard Time",
        "America/Santiago Chile/Continental",
    ),
    (
        "Newfoundland Standard Time",
        "America/St_Johns Canada/Newfoundland",
    ),
    ("Tocantins Standard Time", "America/Araguaina"),
    (
        "E. South America Standard Time",
        "America/Sao_Paulo Brazil/East",
    ),
    (
        "SA Eastern Standard Time",
        "America/Cayenne Antarctica/Rothera Antarctica/Palmer America/Fortaleza America/Belem \
         America/Maceio America/Recife America/Santarem Atlantic/Stanley America/Paramaribo \
         Etc/GMT+3",
    ),
    (
        "Argentina Standard Time",
        "America/Argentina/Buenos_Aires America/Buenos_Aires America/Argentina/La_Rioja \
         America/Argentina/Rio_Gallegos America/Argentina/Salta America/Argentina/San_Juan \
         America/Argentina/San_Luis America/Argentina/Tucuman America/Argentina/Ushuaia \
         America/Argentina/Catamarca America/Catamarca America/Argentina/ComodRivadavia \
         America/Argentina/Cordoba America/Cordoba America/Rosario America/Argentina/Jujuy \
         America/Jujuy America/Argentina/Mendoza America/Mendoza",
    ),
    ("Greenland Standard Time", "America/Nuuk America/Godthab"),
    ("Montevideo Standard Time", "America/Montevideo"),
    (
        "Magallanes Standard Time",
        "America/Punta_Arenas America/Coyhaique",
    ),
    ("Saint Pierre Standard Time", "America/Miquelon"),
    ("Bahia Standard Time", "America/Bahia"),
    (
        "UTC-02",
        "Etc/GMT+2 America/Noronha Brazil/DeNoronha Atlantic/South_Georgia",
    ),
    (
        "Azores Standard Time",
        "Atlantic/Azores America/Scoresbysund",
    ),
    ("Cape Verde Standard Time", "Atlantic/Cape_Verde Etc/GMT+1"),
    (
        "UTC",
        "Etc/UTC Etc/UCT Etc/Universal Etc/Zulu UCT UTC Universal Zulu Etc/GMT Etc/GMT+0 \
         Etc/GMT-0 Etc/GMT0 Etc/Greenwich GMT GMT+0 GMT-0 GMT0 Greenwich",
    ),
    (
        "GMT Standard Time",
        "Europe/London Europe/Belfast GB GB-Eire Atlantic/Canary Atlantic/Faroe Atlantic/Faeroe \
         Europe/Guernsey Europe/Dublin Eire Europe/Isle_of_Man Europe/Jersey Europe/Lisbon \
         Portugal WET Atlantic/Madeira",
    ),
    (
        "Greenwich Standard Time",
        "Atlantic/Reykjavik Iceland Africa/Ouagadougou Africa/Abidjan Africa/Accra \
         America/Danmarkshavn Africa/Banjul Africa/Conakry Africa/Bissau Africa/Monrovia \
         Africa/Bamako Africa/Timbuktu Africa/Nouakchott Atlantic/St_Helena Africa/Freetown \
         Africa/Dakar Africa/Lome",
    ),
    ("Sao Tome Standard Time", "Africa/Sao_Tome"),
    ("Morocco Standard Time", "Africa/Casablanca Africa/El_Aaiun"),
    (
        "W. Europe Standard Time",
        "Europe/Berlin Europe/Andorra Europe/Vienna Europe/Zurich Europe/Busingen \
         Europe/Gibraltar Europe/Rome Europe/Vaduz Europe/Luxembourg Europe/Monaco Europe/Malta \
         Europe/Amsterdam Europe/Oslo Europe/Stockholm Arctic/Longyearbyen Atlantic/Jan_Mayen \
         Europe/San_Marino Europe/Vatican",
    ),
    (
        "Central Europe Standard Time",
        "Europe/Budapest Europe/Tirane Europe/Prague Europe/Podgorica Europe/Belgrade \
         Europe/Ljubljana Europe/Bratislava",
    ),
    (
        "Romance Standard Time",
        "Europe/Paris Europe/Brussels CET MET Europe/Copenhagen Europe/Madrid Africa/Ceuta",
    ),
    (
        "Central European Standard Time",
        "Europe/Warsaw Poland Europe/Sarajevo Europe/Zagreb Europe/Skopje",
    ),
    (
        "W. Central Africa Standard Time",
        "Africa/Lagos Africa/Luanda Africa/Porto-Novo Africa/Kinshasa Africa/Bangui \
         Africa/Brazzaville Africa/Douala Africa/Algiers Africa/Libreville Africa/Malabo \
         Africa/Niamey Africa/Ndjamena Africa/Tunis Etc/GMT-1",
    ),
    ("Jordan Standard Time", "Asia/Amman"),
    (
        "GTB Standard Time",
        "Europe/Bucharest Asia/Nicosia Europe/Nicosia Asia/Famagusta Europe/Athens EET",
    ),
    ("Middle East Standard Time", "Asia/Beirut"),
    ("Egypt Standard Time", "Africa/Cairo Egypt"),
    ("E. Europe Standard Time", "Europe/Chisinau Europe/Tiraspol"),
    ("Syria Standard Time", "Asia/Damascus"),
    ("West Bank Standard Time", "Asia/Hebron Asia/Gaza"),
    (
        "South Africa Standard Time",
        "Africa/Johannesburg Africa/Bujumbura Africa/Gaborone Africa/Lubumbashi Africa/Maseru \
         Africa/Blantyre Africa/Maputo Africa/Kigali Africa/Mbabane Africa/Lusaka Africa/Harare \
         Etc/GMT-2",
    ),
    (
        "FLE Standard Time",
        "Europe/Kyiv Europe/Kiev Europe/Zaporozhye Europe/Uzhgorod Europe/Mariehamn Europe/Sofia \
         Europe/Tallinn Europe/Helsinki Europe/Vilnius Europe/Riga",
    ),
    (
        "Israel Standard Time",
        "Asia/Jerusalem Asia/Tel_Aviv Israel",
    ),
    ("South Sudan Standard Time", "Africa/Juba"),
    ("Kaliningrad Standard Time", "Europe/Kaliningrad"),
    ("Sudan Standard Time", "Africa/Khartoum"),
    ("Libya Standard Time", "Africa/Tripoli Libya"),
    ("Namibia Standard Time", "Africa/Windhoek"),
    ("Arabic Standard Time", "Asia/Baghdad"),
    (
        "Turkey Standard Time",
        "Europe/Istanbul Asia/Istanbul Turkey",
    ),
    (
        "Arab Standard Time",
        "Asia/Riyadh Asia/Bahrain Asia/Kuwait Asia/Qatar Asia/Aden",
    ),
    ("Belarus Standard Time", "Europe/Minsk"),
    (
        "Russian Standard Time",
        "Europe/Moscow W-SU Europe/Kirov Europe/Simferopol",
    ),
    (
        "E. Africa Standard Time",
        "Africa/Nairobi Antarctica/Syowa Africa/Djibouti Africa/Asmara Africa/Asmera \
         Africa/Addis_Ababa Indian/Comoro Indian/Antananarivo Africa/Mogadishu \
         Africa/Dar_es_Salaam Africa/Kampala Indian/Mayotte Etc/GMT-3",
    ),
    ("Iran Standard Time", "Asia/Tehran Iran"),
    ("Arabian Standard Time", "Asia/Dubai Asia/Muscat Etc/GMT-4"),
    (
        "Astrakhan Standard Time",
        "Europe/Astrakhan Europe/Ulyanovsk",
    ),
    ("Azerbaijan Standard Time", "Asia/Baku"),
    ("Russia Time Zone 3", "Europe/Samara"),
    (
        "Mauritius Standard Time",
        "Indian/Mauritius Indian/Reunion Indian/Mahe",
    ),
    ("Saratov Standard Time", "Europe/Saratov"),
    ("Georgian Standard Time", "Asia/Tbilisi"),
    ("Volgograd Standard Time", "Europe/Volgograd"),
    ("Caucasus Standard Time", "Asia/Yerevan"),
    ("Afghanistan Standard Time", "Asia/Kabul"),
    (
        "West Asia Standard Time",
        "Asia/Tashkent Antarctica/Mawson Asia/Oral Asia/Almaty Asia/Aqtau Asia/Aqtobe \
         Asia/Atyrau Asia/Qostanay Indian/Maldives Indian/Kerguelen Asia/Dushanbe Asia/Ashgabat \
         Asia/Ashkhabad Asia/Samarkand Etc/GMT-5",
    ),
    ("Ekaterinburg Standard Time", "Asia/Yekaterinburg"),
    ("Pakistan Standard Time", "Asia/Karachi"),
    ("Qyzylorda Standard Time", "Asia/Qyzylorda"),
    ("India Standard Time", "Asia/Kolkata Asia/Calcutta"),
    ("Sri Lanka Standard Time", "Asia/Colombo"),
    ("Nepal Standard Time", "Asia/Kathmandu Asia/Katmandu"),
    (
        "Central Asia Standard Time",
        "Asia/Bishkek Antarctica/Vostok Asia/Urumqi Asia/Kashgar Indian/Chagos Etc/GMT-6",
    ),
    (
        "Bangladesh Standard Time",
        "Asia/Dhaka Asia/Dacca Asia/Thimphu Asia/Thimbu",
    ),
    ("Omsk Standard Time", "Asia/Omsk"),
    (
        "Myanmar Standard Time",
        "Asia/Yangon Asia/Rangoon Indian/Cocos",
    ),
    (
        "SE Asia Standard Time",
        "Asia/Bangkok Antarctica/Davis Indian/Christmas Asia/Jakarta Asia/Pontianak \
         Asia/Phnom_Penh Asia/Vientiane Asia/Ho_Chi_Minh Asia/Saigon Etc/GMT-7",
    ),
    ("Altai Standard Time", "Asia/Barnaul"),
    ("W. Mongolia Standard Time", "Asia/Hovd"),
    (
        "North Asia Standard Time",
        "Asia/Krasnoyarsk Asia/Novokuznetsk",
    ),
    ("N. Central Asia Standard Time", "Asia/Novosibirsk"),
    ("Tomsk Standard Time", "Asia/Tomsk"),
    (
        "China Standard Time",
        "Asia/Shanghai Asia/Chongqing Asia/Chungking Asia/Harbin PRC Asia/Hong_Kong Hongkong \
         Asia/Macau Asia/Macao",
    ),
    ("North Asia East Standard Time", "Asia/Irkutsk"),
    (
        "Singapore Standard Time",
        "Asia/Singapore Singapore Asia/Brunei Asia/Makassar Asia/Ujung_Pandang Asia/Kuala_Lumpur \
         Asia/Kuching Asia/Manila Etc/GMT-8",
    ),
    (
        "W. Australia Standard Time",
        "Australia/Perth Australia/West",
    ),
    ("Taipei Standard Time", "Asia/Taipei ROC"),
    (
        "Ulaanbaatar Standard Time",
        "Asia/Ulaanbaatar Asia/Ulan_Bator Asia/Choibalsan",
    ),
    ("Aus Central W. Standard Time", "Australia/Eucla"),
    ("Transbaikal Standard Time", "Asia/Chita"),
    (
        "Tokyo Standard Time",
        "Asia/Tokyo Japan Asia/Jayapura Pacific/Palau Asia/Dili Etc/GMT-9",
    ),
    ("North Korea Standard Time", "Asia/Pyongyang"),
    ("Korea Standard Time", "Asia/Seoul ROK"),
    ("Yakutsk Standard Time", "Asia/Yakutsk Asia/Khandyga"),
    (
        "Cen. Australia Standard Time",
        "Australia/Adelaide Australia/South Australia/Broken_Hill Australia/Yancowinna",
    ),
    (
        "AUS Central Standard Time",
        "Australia/Darwin Australia/North",
    ),
    (
        "E. Australia Standard Time",
        "Australia/Brisbane Australia/Queensland Australia/Lindeman",
    ),
    (
        "AUS Eastern Standard Time",
        "Australia/Sydney Australia/ACT Australia/Canberra Australia/NSW Australia/Melbourne \
         Australia/Victoria",
    ),
    (
        "West Pacific Standard Time",
        "Pacific/Port_Moresby Antarctica/DumontDUrville Pacific/Chuuk Pacific/Truk Pacific/Yap \
         Pacific/Guam Pacific/Saipan Etc/GMT-10",
    ),
    (
        "Tasmania Standard Time",
        "Australia/Hobart Australia/Tasmania Australia/Currie Antarctica/Macquarie",
    ),
    (
        "Vladivostok Standard Time",
        "Asia/Vladivostok Asia/Ust-Nera",
    ),
    (
        "Lord Howe Standard Time",
        "Australia/Lord_Howe Australia/LHI",
    ),
    ("Bougainville Standard Time", "Pacific/Bougainville"),
    ("Russia Time Zone 10", "Asia/Srednekolymsk"),
    ("Magadan Standard Time", "Asia/Magadan"),
    ("Norfolk Standard Time", "Pacific/Norfolk"),
    ("Sakhalin Standard Time", "Asia/Sakhalin"),
    (
        "Central Pacific Standard Time",
        "Pacific/Guadalcanal Antarctica/Casey Pacific/Pohnpei Pacific/Ponape Pacific/Kosrae \
         Pacific/Noumea Pacific/Efate Etc/GMT-11",
    ),
    ("Russia Time Zone 11", "Asia/Kamchatka Asia/Anadyr"),
    (
        "New Zealand Standard Time",
        "Pacific/Auckland NZ Antarctica/McMurdo Antarctica/South_Pole",
    ),
    (
        "UTC+12",
        "Etc/GMT-12 Pacific/Tarawa Pacific/Majuro Pacific/Kwajalein Kwajalein Pacific/Nauru \
         Pacific/Funafuti Pacific/Wake Pacific/Wallis",
    ),
    ("Fiji Standard Time", "Pacific/Fiji"),
    ("Chatham Islands Standard Time", "Pacific/Chatham NZ-CHAT"),
    (
        "UTC+13",
        "Etc/GMT-13 Pacific/Kanton Pacific/Enderbury Pacific/Fakaofo",
    ),
    ("Tonga Standard Time", "Pacific/Tongatapu"),
    ("Samoa Standard Time", "Pacific/Apia"),
    (
        "Line Islands Standard Time",
        "Pacific/Kiritimati Etc/GMT-14",
    ),
];

/// The Windows zone that covers the IANA zone `iana`, or `None` for a zone Windows has no name for.
pub fn windows_for(iana: &str) -> Option<&'static str> {
    ZONES
        .iter()
        .find(|(_, covers)| covers.split(' ').any(|z| z.eq_ignore_ascii_case(iana)))
        .map(|(name, _)| *name)
}

/// The zone a Microsoft calendar means by `name`: a Windows name, or an IANA one, which it also
/// writes. `here` is this computer's zone. `None` for a name neither knows, such as the made-up
/// `tzone://Microsoft/Custom` of an old desktop Outlook.
pub fn zone_of(name: &str, here: Tz) -> Option<Tz> {
    let name = name.trim();
    if name.eq_ignore_ascii_case("tzone://Microsoft/Utc") {
        return Some(Tz::UTC);
    }
    if let Some((_, covers)) = ZONES.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)) {
        return if name.eq_ignore_ascii_case("UTC") {
            Some(Tz::UTC)
        } else if covers.split(' ').any(|z| z == here.name()) {
            Some(here)
        } else {
            covers.split(' ').next()?.parse().ok()
        };
    }
    name.parse().ok()
}

/// `zone` as a Microsoft calendar would hand it back: through its Windows name when it has one. PM
/// saves an event under this zone rather than the one picked, so that what it sent and what Outlook
/// then says are the same words. The clock reads the same in both.
pub fn settled(zone: Tz, here: Tz) -> Tz {
    windows_for(zone.name())
        .and_then(|name| zone_of(name, here))
        .unwrap_or(zone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Every zone in the table is one PM's zone data knows, and none is under two Windows names.
    #[test]
    fn every_zone_is_known_and_has_one_windows_name() {
        let mut seen = HashSet::new();
        for (windows, covers) in ZONES {
            for zone in covers.split(' ') {
                assert!(zone.parse::<Tz>().is_ok(), "{windows}: {zone}");
                assert!(seen.insert(zone), "{zone} is listed twice");
                assert_eq!(windows_for(zone), Some(*windows));
            }
        }
        assert_eq!(ZONES.len(), 142);
    }

    #[test]
    fn this_computers_zone_wins_inside_its_windows_zone() {
        use chrono_tz::{America, Asia, Europe};
        let name = "W. Europe Standard Time";
        assert_eq!(zone_of(name, Europe::Amsterdam), Some(Europe::Amsterdam));
        assert_eq!(zone_of(name, Europe::London), Some(Europe::Berlin));
        assert_eq!(
            zone_of("w. europe standard time", Europe::Rome),
            Some(Europe::Rome)
        );
        assert_eq!(
            zone_of("India Standard Time", Asia::Calcutta),
            Some(Asia::Calcutta)
        );
        assert_eq!(
            zone_of("India Standard Time", Europe::London),
            Some(Asia::Kolkata)
        );
        assert_eq!(
            zone_of("America/New_York", Europe::London),
            Some(America::New_York)
        );
        assert_eq!(zone_of("UTC", Europe::London), Some(Tz::UTC));
        assert_eq!(
            zone_of("tzone://Microsoft/Utc", Europe::London),
            Some(Tz::UTC)
        );
        assert_eq!(zone_of("tzone://Microsoft/Custom", Europe::London), None);
        assert_eq!(zone_of("", Europe::London), None);
    }

    /// Settling twice changes nothing, so what PM sends is what it reads back.
    #[test]
    fn a_settled_zone_stays_settled() {
        use chrono_tz::Europe;
        for here in [Europe::Amsterdam, Europe::London, Tz::UTC] {
            for (_, covers) in ZONES {
                for zone in covers.split(' ') {
                    let zone: Tz = zone.parse().unwrap();
                    let once = settled(zone, here);
                    assert_eq!(settled(once, here), once, "{zone} {here}");
                }
            }
        }
        assert_eq!(settled(Europe::Vienna, Europe::Rome), Europe::Rome);
        assert_eq!(settled(Europe::Vienna, Europe::London), Europe::Berlin);
    }
}
