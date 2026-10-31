/*eslint-env node, mocha*/

/**
 * DiffCore generateTreeDiff on two containment edges the stock suite does not
 * build from a live tree:
 *   1. move a child out of a container, then delete that container
 *   2. create a second container, move a child into it, and add new children there
 *
 * Uses stock Core (corediff.js), not MergeCore.
 */

var testFixture = require('../../_globals.js'),
    Memory = require('../../../src/server/storage/memory');

describe('corediff merge-edge containment', function () {
    'use strict';

    var gmeConfig = testFixture.getGmeConfig(),
        expect = testFixture.expect,
        Q = testFixture.Q,
        logger = testFixture.logger.fork('corediff.merge-edge'),
        Core = testFixture.requirejs('common/core/core'),
        CONSTANTS = testFixture.requirejs('common/storage/constants'),
        projectId = 'guest+corediffMergeEdge',
        memory,
        project,
        core;

    function adaptProject(dbProject) {
        var rawInsert = dbProject.insertObject.bind(dbProject);
        dbProject.ID_NAME = CONSTANTS.MONGO_ID;
        dbProject.loadPaths = function (rootHash, paths, callback) {
            callback(null, {});
        };
        dbProject.insertObject = function (obj, stackedOrCb) {
            if (typeof stackedOrCb === 'function') {
                return rawInsert(obj, stackedOrCb);
            }
            if (stackedOrCb && typeof stackedOrCb === 'object') {
                return;
            }
            return rawInsert(obj);
        };
        return dbProject;
    }

    function persist(root) {
        var persisted = core.persist(root),
            hashes = Object.keys(persisted.objects || {}),
            chain = Q(),
            i;

        for (i = 0; i < hashes.length; i += 1) {
            (function (entry) {
                var data = entry && entry.newData ? entry.newData : entry;
                chain = chain.then(function () {
                    return Q.ninvoke(project, 'insertObject', data);
                });
            }(persisted.objects[hashes[i]]));
        }

        return chain.then(function () {
            return persisted.rootHash;
        });
    }

    /**
     * Nodes in a patch that carry their own guid (skip obstruction maps).
     * @param {object} diff
     * @returns {object[]}
     */
    function nodesInDiff(diff) {
        var found = [],
            skip = {
                oGuids: true,
                ooGuids: true,
                oBaseGuids: true,
                attr: true,
                reg: true,
                pointer: true,
                set: true,
                meta: true
            };

        function walk(node) {
            var keys,
                i;
            if (!node || typeof node !== 'object') {
                return;
            }
            if (typeof node.guid === 'string') {
                found.push(node);
            }
            keys = Object.keys(node);
            for (i = 0; i < keys.length; i += 1) {
                if (skip[keys[i]]) {
                    continue;
                }
                if (node[keys[i]] && typeof node[keys[i]] === 'object') {
                    walk(node[keys[i]]);
                }
            }
        }

        walk(diff);
        return found;
    }

    function byGuid(diff, guid) {
        return nodesInDiff(diff).filter(function (node) {
            return node.guid === guid;
        });
    }

    beforeEach(function (done) {
        memory = new Memory(logger.fork('memory'), gmeConfig);
        memory.openDatabase()
            .then(function () {
                return memory.createProject(projectId);
            })
            .then(function (dbProject) {
                project = adaptProject(dbProject);
                core = new Core(project, {
                    globConf: gmeConfig,
                    logger: logger.fork('core')
                });
            })
            .nodeify(done);
    });

    afterEach(function (done) {
        Q()
            .then(function () {
                if (memory) {
                    return memory.deleteProject(projectId);
                }
            })
            .then(function () {
                if (memory) {
                    return memory.closeDatabase();
                }
            })
            .nodeify(done);
    });

    it('move out of a container that is then deleted is a move plus a delete', function (done) {
        var root = core.createNode({}),
            kind = core.createNode({parent: root, relid: 'kind'}),
            c1 = core.createNode({parent: root, base: kind, relid: 'c1'}),
            c2 = core.createNode({parent: root, base: kind, relid: 'c2'}),
            a = core.createNode({parent: c1, base: kind, relid: 'a'}),
            b = core.createNode({parent: c1, base: kind, relid: 'b'}),
            c = core.createNode({parent: c2, base: kind, relid: 'c'}),
            d = core.createNode({parent: c2, base: kind, relid: 'd'}),
            guidA = core.getGuid(a),
            guidB = core.getGuid(b),
            guidC1 = core.getGuid(c1),
            guidC = core.getGuid(c),
            guidD = core.getGuid(d);

        core.setAttribute(c1, 'name', 'one');
        core.setAttribute(c2, 'name', 'two');
        core.setAttribute(a, 'name', 'A');
        core.setAttribute(b, 'name', 'B');
        core.setAttribute(c, 'name', 'C');
        core.setAttribute(d, 'name', 'D');

        persist(root)
            .then(function (hash) {
                return Q.all([
                    Q.ninvoke(core, 'loadRoot', hash),
                    Q.ninvoke(core, 'loadRoot', hash)
                ]);
            })
            .then(function (roots) {
                var loaded = roots[0],
                    ancestor = roots[1];
                return Q.all([
                    Q.ninvoke(core, 'loadByPath', loaded, '/c1/a'),
                    Q.ninvoke(core, 'loadByPath', loaded, '/c2'),
                    Q.ninvoke(core, 'loadByPath', loaded, '/c1')
                ]).then(function (nodes) {
                    core.moveNode(nodes[0], nodes[1]);
                    core.deleteNode(nodes[2]);
                    return persist(loaded).then(function () {
                        return Q.ninvoke(core, 'generateTreeDiff', ancestor, loaded);
                    });
                });
            })
            .then(function (diff) {
                var moved = byGuid(diff, guidA),
                    removedContainer = byGuid(diff, guidC1),
                    stayed = byGuid(diff, guidB);

                expect(moved).to.have.length(1);
                expect(moved[0].movedFrom).to.equal('/c1/a');
                expect(moved[0].removed).to.not.equal(true);

                expect(removedContainer).to.have.length(1);
                expect(removedContainer[0].removed).to.equal(true);

                // Leftover child is not its own diff entry. DiffCore keeps it
                // inside the removed container instead of exploding the subtree.
                expect(stayed).to.have.length(0);

                expect(byGuid(diff, guidC)).to.have.length(0);
                expect(byGuid(diff, guidD)).to.have.length(0);
            })
            .nodeify(done);
    });

    it('move into a new container that also gains new children is a move plus creates', function (done) {
        var root = core.createNode({}),
            kind = core.createNode({parent: root, relid: 'kind'}),
            c1 = core.createNode({parent: root, base: kind, relid: 'c1'}),
            a = core.createNode({parent: c1, base: kind, relid: 'a'}),
            b = core.createNode({parent: c1, base: kind, relid: 'b'}),
            guidA = core.getGuid(a),
            guidB = core.getGuid(b),
            guidC1 = core.getGuid(c1);

        core.setAttribute(c1, 'name', 'one');
        core.setAttribute(a, 'name', 'A');
        core.setAttribute(b, 'name', 'B');

        persist(root)
            .then(function (hash) {
                return Q.all([
                    Q.ninvoke(core, 'loadRoot', hash),
                    Q.ninvoke(core, 'loadRoot', hash)
                ]);
            })
            .then(function (roots) {
                var loaded = roots[0],
                    ancestor = roots[1];
                return Q.all([
                    Q.ninvoke(core, 'loadByPath', loaded, '/c1/a'),
                    Q.ninvoke(core, 'loadByPath', loaded, ''),
                    Q.ninvoke(core, 'loadByPath', loaded, '/kind')
                ]).then(function (nodes) {
                    var c2 = core.createNode({parent: nodes[1], base: nodes[2], relid: 'c2'}),
                        e = core.createNode({parent: c2, base: nodes[2], relid: 'e'}),
                        f = core.createNode({parent: c2, base: nodes[2], relid: 'f'}),
                        guidC2 = core.getGuid(c2),
                        guidE = core.getGuid(e),
                        guidF = core.getGuid(f);

                    core.setAttribute(c2, 'name', 'two');
                    core.setAttribute(e, 'name', 'E');
                    core.setAttribute(f, 'name', 'F');
                    core.moveNode(nodes[0], c2);

                    return persist(loaded).then(function () {
                        return Q.ninvoke(core, 'generateTreeDiff', ancestor, loaded);
                    }).then(function (diff) {
                        return {
                            diff: diff,
                            guidC2: guidC2,
                            guidE: guidE,
                            guidF: guidF
                        };
                    });
                });
            })
            .then(function (result) {
                var diff = result.diff,
                    moved = byGuid(diff, guidA),
                    createdContainer = byGuid(diff, result.guidC2),
                    extraE = byGuid(diff, result.guidE),
                    extraF = byGuid(diff, result.guidF);

                expect(moved).to.have.length(1);
                expect(moved[0].movedFrom).to.equal('/c1/a');
                expect(moved[0].removed).to.not.equal(true);

                expect(createdContainer).to.have.length(1);
                expect(createdContainer[0].removed).to.equal(false);
                expect(createdContainer[0].movedFrom).to.equal(undefined);
                expect(createdContainer[0].hash).to.be.a('string');

                expect(extraE).to.have.length(1);
                expect(extraE[0].removed).to.equal(false);
                expect(extraE[0].movedFrom).to.equal(undefined);

                expect(extraF).to.have.length(1);
                expect(extraF[0].removed).to.equal(false);
                expect(extraF[0].movedFrom).to.equal(undefined);

                expect(byGuid(diff, guidB)).to.have.length(0);
                // Old container stays, but losing a child marks its child list.
                expect(byGuid(diff, guidC1)).to.have.length(1);
                expect(byGuid(diff, guidC1)[0].removed).to.not.equal(true);
                expect(byGuid(diff, guidC1)[0].childrenListChanged).to.equal(true);
            })
            .nodeify(done);
    });
});
