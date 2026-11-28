/*eslint-env node, mocha*/

/**
 * Verifies Core / CoreQ / GMENode AnnotateDiffMergeCore onion integration.
 * Uses in-memory storage only (no Mongo / GMEAuth).
 */

var testFixture = require('../../_globals.js'),
    Memory = require('../../../src/server/storage/memory');

describe('Core / CoreQ / GMENode AnnotateDiffMergeCore hook', function () {
    'use strict';

    var gmeConfig = testFixture.getGmeConfig(),
        expect = testFixture.expect,
        Q = testFixture.Q,
        logger = testFixture.logger.fork('annotatediffmergecore.spec'),
        Core = testFixture.requirejs('common/core/core'),
        CoreQ = testFixture.requirejs('common/core/coreQ'),
        getGmeNode = testFixture.requirejs('client/gmeNodeGetter'),
        CONSTANTS = testFixture.requirejs('common/storage/constants'),
        projectId = 'guest+annotateHookTest',
        memory,
        project;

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

    beforeEach(function (done) {
        Core.registerAnnotateDiffMergeCore(null);
        memory = new Memory(logger.fork('memory'), gmeConfig);
        memory.openDatabase()
            .then(function () {
                return memory.createProject(projectId);
            })
            .then(function (dbProject) {
                project = adaptProject(dbProject);
            })
            .nodeify(done);
    });

    afterEach(function (done) {
        Core.registerAnnotateDiffMergeCore(null);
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

    it('should provide dormant annotation defaults on stock Core without a registered layer', function (done) {
        var core = new CoreQ(project, {
                globConf: gmeConfig,
                logger: logger.fork('stockCore')
            }),
            root = core.createNode({}),
            child = core.createNode({parent: root, relid: 'c'}),
            gmeState = {
                core: core,
                nodes: {
                    '/c': {node: child}
                }
            },
            gmeChild = getGmeNode('/c', logger.fork('gmeNode'), gmeState, function () {
                return '/c';
            });

        expect(core.isDiffMergeActive()).to.equal(false);
        expect(core.getDiffStatus(child)).to.equal('unchanged');
        expect(core.getConflicts(child)).to.deep.equal([]);
        expect(core.getConflictingNodePaths(child)).to.deep.equal([]);
        expect(core.getAllConflicts()).to.deep.equal([]);
        expect(core.getMergeCost()).to.equal(null);

        expect(gmeChild.getDiffStatus()).to.equal('unchanged');
        expect(gmeChild.getConflictingNodeIds()).to.deep.equal([]);
        expect(gmeChild.getChangedAttributeNames()).to.deep.equal([]);

        core.initDiffSession(root, root)
            .then(function () {
                done(new Error('Expected initDiffSession to reject when no layer registered.'));
            })
            .catch(function (err) {
                expect(err.message).to.match(/not registered/);
                done();
            });
    });

    it('should wrap Core with registered AnnotateDiffMergeCore layer and mirror via GMENode', function (done) {
        function MockAnnotateLayer(innerCore) {
            var k;
            for (k in innerCore) {
                this[k] = innerCore[k];
            }
            this.isDiffMergeActive = function () {
                return true;
            };
            this.getDiffStatus = function (node) {
                return innerCore.getRelid(node) === 'a' ? 'conflicted' : 'unchanged';
            };
            this.getConflictingNodePaths = function (node) {
                return innerCore.getRelid(node) === 'a' ? ['/b'] : [];
            };
            this.loadConflictingNodes = function (node, callback) {
                if (innerCore.getRelid(node) === 'a') {
                    innerCore.loadByPath(innerCore.getParent(node), '/b', function (err, bNode) {
                        callback(err, bNode ? [bNode] : []);
                    });
                    return;
                }
                callback(null, []);
            };
        }

        Core.registerAnnotateDiffMergeCore(MockAnnotateLayer);
        var core = new CoreQ(project, {
                globConf: gmeConfig,
                logger: logger.fork('annotatedCore')
            }),
            root = core.createNode({}),
            nodeA = core.createNode({parent: root, relid: 'a'}),
            nodeB = core.createNode({parent: root, relid: 'b'}),
            gmeState = {
                core: core,
                nodes: {
                    '/a': {node: nodeA},
                    '/b': {node: nodeB}
                }
            },
            gmeA = getGmeNode('/a', logger.fork('gmeA'), gmeState, function () {
                return '/a';
            });

        expect(core.isDiffMergeActive()).to.equal(true);
        expect(core.getDiffStatus(nodeA)).to.equal('conflicted');
        expect(core.getDiffStatus(nodeB)).to.equal('unchanged');
        expect(gmeA.getDiffStatus()).to.equal('conflicted');
        expect(gmeA.getConflictingNodeIds()).to.deep.equal(['/b']);

        core.loadConflictingNodes(nodeA)
            .then(function (nodes) {
                expect(nodes.length).to.equal(1);
                expect(core.getPath(nodes[0])).to.equal('/b');
            })
            .nodeify(done);
    });
});
