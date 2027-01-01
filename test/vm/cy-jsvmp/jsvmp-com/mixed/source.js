function add(a, b) { return a + b; }
var total = 0;
for (var i = 0; i < 5; i++) { if (i % 2 === 0) { total = add(total, i); } else { total -= 1; } }
var obj = { name: "marker-name", list: [1, 2, 3] };
try { throw new Error("marker-err"); } catch (e) { console.log(e.message); }
console.log(total, obj.name, obj.list.length);
