import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

/** A small invented library, generated inside a test's temporary folder. */
export function makeZoteroDatabase(folder: string): DatabaseSync {
  const db = new DatabaseSync(join(folder, 'zotero.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE items(itemID INTEGER, itemTypeID INTEGER, libraryID INTEGER, key TEXT, dateModified TEXT);
    CREATE TABLE itemTypes(itemTypeID INTEGER, typeName TEXT);
    CREATE TABLE deletedItems(itemID INTEGER);
    CREATE TABLE libraries(libraryID INTEGER, type TEXT);
    CREATE TABLE groups(libraryID INTEGER, groupID INTEGER, name TEXT);
    CREATE TABLE itemData(itemID INTEGER, fieldID INTEGER, valueID INTEGER);
    CREATE TABLE itemDataValues(valueID INTEGER, value TEXT);
    CREATE TABLE fields(fieldID INTEGER, fieldName TEXT);
    CREATE TABLE itemCreators(itemID INTEGER, creatorID INTEGER, orderIndex INTEGER, creatorTypeID INTEGER DEFAULT 1);
    CREATE TABLE creatorTypes(creatorTypeID INTEGER, creatorType TEXT);
    INSERT INTO creatorTypes VALUES (1,'author'),(2,'editor');
    CREATE TABLE itemRelations(itemID INTEGER, predicateID INTEGER, object TEXT);
    CREATE TABLE relationPredicates(predicateID INTEGER, predicate TEXT);
    INSERT INTO relationPredicates VALUES (1,'dc:relation'),(2,'owl:sameAs'),(3,'dc:replaces');
    CREATE TABLE creators(creatorID INTEGER, firstName TEXT, lastName TEXT);
    CREATE TABLE itemTags(itemID INTEGER, tagID INTEGER);
    CREATE TABLE tags(tagID INTEGER, name TEXT);
    CREATE TABLE collections(collectionID INTEGER, collectionName TEXT, parentCollectionID INTEGER, libraryID INTEGER, key TEXT);
    CREATE TABLE collectionItems(collectionID INTEGER, itemID INTEGER);
    CREATE TABLE deletedCollections(collectionID INTEGER);
    CREATE TABLE itemAttachments(itemID INTEGER, parentItemID INTEGER);
    CREATE TABLE itemAnnotations(itemID INTEGER, parentItemID INTEGER, type INTEGER, text TEXT, comment TEXT, color TEXT, pageLabel TEXT, sortIndex TEXT, position TEXT);
    INSERT INTO libraries VALUES (1,'user'),(2,'group');
    INSERT INTO groups VALUES (2,42,'Invented group');
    INSERT INTO itemTypes VALUES (1,'journalArticle'),(2,'attachment'),(3,'annotation'),(4,'note');
    INSERT INTO items VALUES
      (1,1,1,'TEST0001','2026-01-01'),(2,1,2,'TEST0002','2026-01-01'),
      (3,1,1,'TEST0003','2026-01-01'),(4,1,1,'TEST0004','2026-01-01'),
      (5,1,1,'TEST0005','2026-01-01'),(6,2,1,'FILE0001','2026-01-01'),
      (7,3,1,'ANNO0001','2026-01-02'),(8,3,1,'ANNO0002','2026-01-02'),
      (9,3,1,'ANNO0003','2026-01-02'),(10,2,2,'FILE0002','2026-01-01'),
      (11,3,2,'ANNO0001','2026-01-03'),(12,2,1,'FILE0003','2026-01-01'),
      (13,3,1,'ANNO0004','2026-01-03'),(14,4,1,'NOTE0001','2026-01-01');
    INSERT INTO deletedItems VALUES (5),(9),(12);
    INSERT INTO fields VALUES (1,'title'),(2,'date'),(3,'DOI'),(4,'publicationTitle'),(5,'citationKey');
    INSERT INTO itemDataValues VALUES (1,'Imaginary moss'),(2,'2025-00-00'),(3,'10.1234/one'),(4,'10.1234/two'),(5,'Fiction Journal'),(6,'moss2025'),(7,'IMAGINARY MOSS');
    INSERT INTO itemData VALUES (1,1,1),(1,2,2),(1,3,3),(1,4,5),(1,5,6),
      (2,1,7),(2,2,2),(2,3,3),(3,1,1),(3,2,2),(3,3,4),(4,1,7),(4,2,2);
    INSERT INTO creators VALUES (1,'Aster','Example');
    INSERT INTO itemCreators(itemID,creatorID,orderIndex) VALUES (1,1,0);
    INSERT INTO tags VALUES (1,'botany'),(2,'question');
    INSERT INTO itemTags VALUES (1,1),(7,2);
    INSERT INTO collections VALUES (1,'Plants',NULL,1,'COLL0001'),
      (2,'Moss',1,1,'COLL0002'),(3,'Shared',NULL,2,'COLL0003'),(4,'Deleted',NULL,1,'COLL0004');
    INSERT INTO deletedCollections VALUES (4);
    INSERT INTO collectionItems VALUES (1,1),(1,3),(1,4),(1,5),(2,1),(3,2);
    INSERT INTO itemAttachments VALUES (6,1),(10,2),(12,1);
    INSERT INTO itemAnnotations VALUES
      (7,6,1,'Invented highlight','Idea','#ffd400','iv','00002','{"pageIndex":2}'),
      (8,6,3,NULL,'Picture','#f19837','1','00003','{"pageIndex":3,"rects":[[30.4,40.6,90,95]]}'),
      (9,6,1,'Deleted',NULL,'#ffd400','1','00004','{"pageIndex":3}'),
      (11,10,4,NULL,'Ink','#2ea8e5','2','00001','{"pageIndex":1}'),
      (13,12,1,'Deleted attachment',NULL,'#ffd400','1','00005','{"pageIndex":4}');
  `);
  return db;
}

export function addReading(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE itemAttachments ADD COLUMN contentType TEXT;
    ALTER TABLE itemAttachments ADD COLUMN lastRead INTEGER;
    UPDATE itemAttachments SET contentType='application/pdf', lastRead=itemID*100;
    INSERT INTO items VALUES (15,2,1,'FILE0004','2026-01-01'),(16,2,1,'FILE0005','2026-01-01');
    INSERT INTO itemAttachments VALUES (15,3,'application/pdf',800),(16,3,'text/html',2000);
  `);
}
