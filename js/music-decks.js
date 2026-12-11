/**
 * Curated music decks for Guilty Tracker:
 * 1) RANDOM_HITSTER_DECK: 48 iconic club/party songs (1969-2024) with verified release years
 *    for instant zero-setup Random Hitster Timeline games.
 * 2) MR_WHITE_SONG_PAIRS: 20 closely-related song pairs where Civilians get Song A
 *    and the hidden Impostor gets Song B (same artist, era, or club vibe).
 */

export const RANDOM_HITSTER_DECK = [
  // 1960s & 1970s
  { title: "Sweet Caroline", artist: "Neil Diamond", releaseYear: 1969 },
  { title: "Bohemian Rhapsody", artist: "Queen", releaseYear: 1975 },
  { title: "Dancing Queen", artist: "ABBA", releaseYear: 1976 },
  { title: "Hotel California", artist: "Eagles", releaseYear: 1976 },
  { title: "Dreams", artist: "Fleetwood Mac", releaseYear: 1977 },
  { title: "Stayin' Alive", artist: "Bee Gees", releaseYear: 1977 },
  { title: "September", artist: "Earth, Wind & Fire", releaseYear: 1978 },
  { title: "YMCA", artist: "Village People", releaseYear: 1978 },
  { title: "Don't Stop Me Now", artist: "Queen", releaseYear: 1978 },
  { title: "Superstition", artist: "Stevie Wonder", releaseYear: 1972 },

  // 1980s
  { title: "Billie Jean", artist: "Michael Jackson", releaseYear: 1982 },
  { title: "Africa", artist: "Toto", releaseYear: 1982 },
  { title: "Sweet Dreams (Are Made of This)", artist: "Eurythmics", releaseYear: 1983 },
  { title: "Girls Just Want to Have Fun", artist: "Cyndi Lauper", releaseYear: 1983 },
  { title: "Take On Me", artist: "a-ha", releaseYear: 1985 },
  { title: "Livin' on a Prayer", artist: "Bon Jovi", releaseYear: 1986 },
  { title: "Never Gonna Give You Up", artist: "Rick Astley", releaseYear: 1987, spotifyId: "4cOdK2wGLETKBW3PvgPWqT" },
  { title: "I Wanna Dance with Somebody", artist: "Whitney Houston", releaseYear: 1987 },
  { title: "Like a Prayer", artist: "Madonna", releaseYear: 1989 },

  // 1990s
  { title: "Smells Like Teen Spirit", artist: "Nirvana", releaseYear: 1991 },
  { title: "What Is Love", artist: "Haddaway", releaseYear: 1993 },
  { title: "Wonderwall", artist: "Oasis", releaseYear: 1995 },
  { title: "Wannabe", artist: "Spice Girls", releaseYear: 1996 },
  { title: "Freed from Desire", artist: "Gala", releaseYear: 1996 },
  { title: "Barbie Girl", artist: "Aqua", releaseYear: 1997 },
  { title: "Blue (Da Ba Dee)", artist: "Eiffel 65", releaseYear: 1998 },
  { title: "...Baby One More Time", artist: "Britney Spears", releaseYear: 1998 },
  { title: "I Want It That Way", artist: "Backstreet Boys", releaseYear: 1999 },

  // 2000s
  { title: "One More Time", artist: "Daft Punk", releaseYear: 2000 },
  { title: "In the End", artist: "Linkin Park", releaseYear: 2000 },
  { title: "Lose Yourself", artist: "Eminem", releaseYear: 2002 },
  { title: "Hey Ya!", artist: "Outkast", releaseYear: 2003 },
  { title: "Crazy in Love", artist: "Beyonce", releaseYear: 2003 },
  { title: "Mr. Brightside", artist: "The Killers", releaseYear: 2004 },
  { title: "Hips Don't Lie", artist: "Shakira", releaseYear: 2006 },
  { title: "Umbrella", artist: "Rihanna", releaseYear: 2007 },
  { title: "Poker Face", artist: "Lady Gaga", releaseYear: 2008 },
  { title: "I Gotta Feeling", artist: "Black Eyed Peas", releaseYear: 2009 },

  // 2010s
  { title: "Levels", artist: "Avicii", releaseYear: 2011 },
  { title: "Call Me Maybe", artist: "Carly Rae Jepsen", releaseYear: 2011 },
  { title: "Get Lucky", artist: "Daft Punk", releaseYear: 2013 },
  { title: "Wake Me Up", artist: "Avicii", releaseYear: 2013 },
  { title: "Uptown Funk", artist: "Mark Ronson ft. Bruno Mars", releaseYear: 2014 },
  { title: "Shake It Off", artist: "Taylor Swift", releaseYear: 2014 },
  { title: "Shape of You", artist: "Ed Sheeran", releaseYear: 2017 },
  { title: "Blinding Lights", artist: "The Weeknd", releaseYear: 2019 },

  // 2020s
  { title: "Levitating", artist: "Dua Lipa", releaseYear: 2020 },
  { title: "As It Was", artist: "Harry Styles", releaseYear: 2022 },
  { title: "Flowers", artist: "Miley Cyrus", releaseYear: 2023 },
  { title: "Espresso", artist: "Sabrina Carpenter", releaseYear: 2024 },
];

export const MR_WHITE_SONG_PAIRS = [
  {
    id: "pair_abba",
    vibe: "ABBA disco classics",
    songA: { title: "Dancing Queen", artist: "ABBA", releaseYear: 1976 },
    songB: { title: "Gimme! Gimme! Gimme!", artist: "ABBA", releaseYear: 1979 },
  },
  {
    id: "pair_queen",
    vibe: "Queen stadium anthems",
    songA: { title: "Bohemian Rhapsody", artist: "Queen", releaseYear: 1975 },
    songB: { title: "Don't Stop Me Now", artist: "Queen", releaseYear: 1978 },
  },
  {
    id: "pair_killers",
    vibe: "2000s indie rock sing-alongs",
    songA: { title: "Mr. Brightside", artist: "The Killers", releaseYear: 2004 },
    songB: { title: "Sex on Fire", artist: "Kings of Leon", releaseYear: 2008 },
  },
  {
    id: "pair_avicii",
    vibe: "Avicii festival anthems",
    songA: { title: "Wake Me Up", artist: "Avicii", releaseYear: 2013 },
    songB: { title: "Levels", artist: "Avicii", releaseYear: 2011 },
  },
  {
    id: "pair_mj",
    vibe: "Michael Jackson 80s hits",
    songA: { title: "Billie Jean", artist: "Michael Jackson", releaseYear: 1982 },
    songB: { title: "Beat It", artist: "Michael Jackson", releaseYear: 1982 },
  },
  {
    id: "pair_daftpunk",
    vibe: "Daft Punk dancefloor icons",
    songA: { title: "One More Time", artist: "Daft Punk", releaseYear: 2000 },
    songB: { title: "Get Lucky", artist: "Daft Punk", releaseYear: 2013 },
  },
  {
    id: "pair_boyband",
    vibe: "90s pop boyband / girlband classics",
    songA: { title: "I Want It That Way", artist: "Backstreet Boys", releaseYear: 1999 },
    songB: { title: "Bye Bye Bye", artist: "*NSYNC", releaseYear: 2000 },
  },
  {
    id: "pair_eurodance",
    vibe: "90s Eurodance club bangers",
    songA: { title: "What Is Love", artist: "Haddaway", releaseYear: 1993 },
    songB: { title: "Rhythm Is a Dancer", artist: "Snap!", releaseYear: 1992 },
  },
  {
    id: "pair_gaga",
    vibe: "Lady Gaga pop anthems",
    songA: { title: "Poker Face", artist: "Lady Gaga", releaseYear: 2008 },
    songB: { title: "Bad Romance", artist: "Lady Gaga", releaseYear: 2009 },
  },
  {
    id: "pair_britney",
    vibe: "Late-90s Britney Spears hits",
    songA: { title: "...Baby One More Time", artist: "Britney Spears", releaseYear: 1998 },
    songB: { title: "Oops!... I Did It Again", artist: "Britney Spears", releaseYear: 2000 },
  },
  {
    id: "pair_80ssynth",
    vibe: "80s synthpop staples",
    songA: { title: "Take On Me", artist: "a-ha", releaseYear: 1985 },
    songB: { title: "Never Gonna Give You Up", artist: "Rick Astley", releaseYear: 1987, spotifyId: "4cOdK2wGLETKBW3PvgPWqT" },
  },
  {
    id: "pair_disco",
    vibe: "70s disco dancefloor classics",
    songA: { title: "September", artist: "Earth, Wind & Fire", releaseYear: 1978 },
    songB: { title: "Stayin' Alive", artist: "Bee Gees", releaseYear: 1977 },
  },
  {
    id: "pair_eminem",
    vibe: "Early-2000s Eminem hits",
    songA: { title: "Lose Yourself", artist: "Eminem", releaseYear: 2002 },
    songB: { title: "Without Me", artist: "Eminem", releaseYear: 2002 },
  },
  {
    id: "pair_weeknd",
    vibe: "80s-inspired synth pop bangers",
    songA: { title: "Blinding Lights", artist: "The Weeknd", releaseYear: 2019 },
    songB: { title: "Levitating", artist: "Dua Lipa", releaseYear: 2020 },
  },
  {
    id: "pair_bonjovi",
    vibe: "80s hair-rock karaoke anthems",
    songA: { title: "Livin' on a Prayer", artist: "Bon Jovi", releaseYear: 1986 },
    songB: { title: "Don't Stop Believin'", artist: "Journey", releaseYear: 1981 },
  },
  {
    id: "pair_rihanna",
    vibe: "Rihanna club classics",
    songA: { title: "Umbrella", artist: "Rihanna", releaseYear: 2007 },
    songB: { title: "We Found Love", artist: "Rihanna", releaseYear: 2011 },
  },
  {
    id: "pair_oasis",
    vibe: "90s Britpop sing-alongs",
    songA: { title: "Wonderwall", artist: "Oasis", releaseYear: 1995 },
    songB: { title: "Don't Look Back in Anger", artist: "Oasis", releaseYear: 1995 },
  },
  {
    id: "pair_divas",
    vibe: "80s pop diva party tracks",
    songA: { title: "I Wanna Dance with Somebody", artist: "Whitney Houston", releaseYear: 1987 },
    songB: { title: "Girls Just Want to Have Fun", artist: "Cyndi Lauper", releaseYear: 1983 },
  },
  {
    id: "pair_party",
    vibe: "2009-2011 club pop anthems",
    songA: { title: "I Gotta Feeling", artist: "Black Eyed Peas", releaseYear: 2009 },
    songB: { title: "Party Rock Anthem", artist: "LMFAO", releaseYear: 2011 },
  },
  {
    id: "pair_modern",
    vibe: "2023-2024 summer pop hits",
    songA: { title: "Flowers", artist: "Miley Cyrus", releaseYear: 2023 },
    songB: { title: "Espresso", artist: "Sabrina Carpenter", releaseYear: 2024 },
  },
];
