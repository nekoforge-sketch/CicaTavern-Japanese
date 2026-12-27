import { workerData } from 'node:worker_threads'
import { dictionaryDatabase, writeEnglishIndex } from './learning-english.mjs'

const { file, source, installId } = workerData
const Database = await dictionaryDatabase()
const db = new Database(file)
try { writeEnglishIndex(db, source, installId) }
finally { db.close() }
