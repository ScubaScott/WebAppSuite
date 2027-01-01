// Tests for Movies' pure rules (dev tool, never deployed).   node tools/movies-tests/core.test.js
const assert = require('assert');
const C = require('../../htdocs/Movies/js/movie-core.js');
let n = 0;
const make = (title, year, dates, extra) => Object.assign(C.emptyMovie('m' + (++n), '2026-01-0' + n + 'T00:00:00.000Z'),
  { title, year, watches: dates.map((date, i) => ({ id: n + '-' + i, date })) }, extra);
const titles = list => list.map(m => m.title).join();

const infos = new Map([[1, { cast: ['Zoë Ray', 'Al Bo'], genres: ['Drama', 'Comedy'] }], [2, { cast: [], genres: ['Action'] }]]);
const movies = [
  make('The Apple', 1999, ['2026-03-01', '2027-01-01'], { tmdb_id: 1, note: 'Loved it', list_ids: ['L1'] }),
  make('Banana', 2005, ['2026'], { tmdb_id: 2 }),
  make('Cherry', null, [''], { cast: ['Typed Star'] }),
  make('Date', 1980, [], { want: true, list_ids: ['L1'] }),
  make('Gone', 2000, ['2026-05-05'], { deleted: true }),
  make('Elder', 1970, ['2026-03-01', '2026-06-01'])
];
const find = o => titles(C.find(movies, infos, o));

// Filters
assert.equal(find({ show: 'watched', sort: 'title' }), 'The Apple,Banana,Cherry,Elder');
assert.equal(find({ show: 'watched', year: '2026' }), 'The Apple,Banana,Elder');
assert.equal(find({ show: 'watched', year: '2027' }), 'The Apple');
assert.equal(find({ show: 'want', year: '2026' }), 'Date', 'the year only applies to watched movies');
assert.equal(find({ listId: 'L1' }), 'The Apple,Date');
assert.equal(find({ genre: 'Action' }), 'Banana');
assert.equal(find({ search: 'zoe' }), 'The Apple', 'actors, without accents');
assert.equal(find({ search: 'typed star' }), 'Cherry');
assert.equal(find({ search: 'LOVED apple' }), 'The Apple', 'title and note together');

// Sorts, both ways; movies without the value come last
assert.equal(find({ show: 'watched', sort: 'watched', dir: 'desc' }), 'The Apple,Elder,Banana,Cherry');
assert.equal(find({ show: 'watched', sort: 'watched', dir: 'asc' }), 'Banana,Elder,The Apple,Cherry');
assert.equal(find({ show: 'watched', year: '2026', sort: 'watched', dir: 'desc' }), 'Elder,The Apple,Banana', 'the watch inside the year counts');
assert.equal(find({ sort: 'release', dir: 'asc' }), 'Elder,Date,The Apple,Banana,Cherry');
assert.equal(find({ sort: 'release', dir: 'desc' }), 'Banana,The Apple,Date,Elder,Cherry');
assert.equal(find({ sort: 'added', dir: 'desc' }), 'Elder,Date,Cherry,Banana,The Apple');

assert.equal(titles(C.findAll(movies, infos, 'zoe', [])), 'The Apple');
assert.equal(titles(C.findAll(movies, infos, 'bnana', [{ tmdb_id: 2, title: 'Banana', year: 2005 }, { tmdb_id: 99, title: 'New', year: 1 }])), 'Banana', 'found through TMDB');

// Counts and years
assert.deepEqual(C.counts(movies, '2026'), { movies: 3, viewings: 4 });
assert.deepEqual(C.counts(movies), { movies: 4, viewings: 6 });
assert.deepEqual(C.watchYears(movies), ['2027', '2026']);
assert.deepEqual(C.genres(movies, infos), ['Action', 'Comedy', 'Drama']);

// Dates
const now = '2027-01-15';
['', '2027', '1999', '2027-01-15', '2024-02-29'].forEach(d => assert(C.validDate(d, now), d));
['2028', '2027-01-16', '2026-02-30', '2026-13-01', '27', 'x', '1800'].forEach(d => assert(!C.validDate(d, now), d));
assert.equal(C.today(new Date(2027, 0, 5, 23, 59)), '2027-01-05');
assert.equal(C.thisMinute(new Date(2027, 0, 5, 9, 7)), '2027-01-05T09:07');
assert(C.validDate('2027-01-15T10:30', '2027-01-15T10:30') && C.validDate('2027-01-15', '2027-01-15T10:30'));
['2027-01-15T10:31', '2027-01-16', '2026-01-01T24:00', '2026-01-01T10:60', '2026-01-01T10'].forEach(d => assert(!C.validDate(d, '2027-01-15T10:30'), d));
assert(/\d:07/.test(C.dateText('2027-01-05T09:07')) && !/:07/.test(C.dateText('2027-01-05T09:07', true)));
assert.equal(C.lastWatch({ watches: [{ date: '2026-03-01T10:00' }, { date: '2026-03-01' }, { date: '2026-03-01T09:00' }] }), '2026-03-01T10:00');
assert.equal(C.dateText('2026'), '2026');
assert.equal(C.dateText(''), 'Date unknown');
assert.equal(C.parseYear(''), null);
assert.equal(C.parseYear('1999'), 1999);
assert.equal(C.parseYear('99'), undefined);

// Duplicates
assert.equal(C.duplicate(movies, { tmdb_id: 1, title: 'Other', year: 1 }).title, 'The Apple');
assert.equal(C.duplicate(movies, { title: 'banana', year: 2005 }).title, 'Banana', 'typed in, same title and year');
assert.equal(C.duplicate(movies, { tmdb_id: 99, title: 'Banana', year: 2005 }), null, 'two TMDB entries are two movies');
assert.equal(C.duplicate(movies, { title: 'Gone', year: 2000 }), null, 'deleted movies do not count');

// The same movie and list made on two devices
const u = (o, id, at) => Object.assign(C.emptyMovie(id, at), o);
const L = (id, name, at) => ({ id, name, created_at: at, deleted: false });
const twice = [
  u({ tmdb_id: 7, title: 'Dune', watches: [{ id: 'w2', date: '2027' }], list_ids: ['b'], note: 'Second' }, 'y', '2'),
  u({ tmdb_id: 7, title: 'Dune', want: true, list_ids: ['a'], note: 'First' }, 'x', '1'),
  u({ tmdb_id: 8, title: 'Other', list_ids: ['b', 'a'] }, 'z', '3'),
  u({ title: 'Typed' }, 't1', '4'), u({ title: 'Typed' }, 't2', '5')
];
const lists = [L('a', 'Fun', '1'), L('b', ' fun', '2'), L('c', 'Sad', '3')];
const joined = C.mergeDuplicates(twice, lists);
const byId = Object.fromEntries(joined.movies.map(m => [m.id, m]));
assert.deepEqual(joined.lists.map(l => [l.id, l.deleted]), [['b', true]]);
assert(byId.y.deleted && !byId.x.deleted && !byId.t1 && !byId.t2, 'the older stays; typed movies are left alone');
assert.deepEqual([byId.x.watches.length, byId.x.want, byId.x.list_ids, byId.x.note], [1, false, ['a'], 'First\nSecond']);
assert.deepEqual(byId.z.list_ids, ['a']);
const apply = (old, changed) => old.map(r => changed.find(c => c.id === r.id) || r);
const after = C.mergeDuplicates(apply(twice, joined.movies), apply(lists, joined.lists));
assert.deepEqual(after, { movies: [], lists: [] }, 'nothing is left to join');
assert.deepEqual(C.mergeDuplicates(twice.slice().reverse(), lists.slice().reverse()).movies.find(m => m.id === 'x'), byId.x, 'every device gets the same answer');

// Share text: notes only when asked for
assert.equal(C.movieText(movies[0], infos.get(1)), 'The Apple (1999)\nWith Zoë Ray, Al Bo\nhttps://www.themoviedb.org/movie/1');
assert(C.movieText(movies[0], infos.get(1), { notes: true }).includes('My note: Loved it'));
assert.equal(C.movieText(movies[2], undefined), 'Cherry\nWith Typed Star');
assert.equal(C.listText('Fun', [movies[0], movies[2]]), 'Fun\n\n1. The Apple (1999)\n2. Cherry');
assert(C.listText('Fun', [movies[0]], { notes: true }).includes('   Loved it'));
console.log('core: all passed');
