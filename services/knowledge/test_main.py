import os
import unittest
from fastapi import HTTPException
from unittest.mock import patch
from main import chunks, embedding, investigate, local_embedding, retrieve, redact, answer, RetrieveRequest, complete, structured, ANSWER_SCHEMA, code_chunks, cosine

class KnowledgeTests(unittest.TestCase):
    def test_code_chunks_preserve_lines_and_exclude_secrets(self):
        text="class Orders:\n    pass\n\ndef submit():\n    return 1\n"
        parts=code_chunks("src/orders.py",text)
        self.assertEqual(parts[0]["start_line"],1)
        self.assertEqual(parts[-1]["end_line"],5)
        for part in parts:
            self.assertEqual(part["content"],"\n".join(text.splitlines()[part["start_line"]-1:part["end_line"]]))
        self.assertEqual(code_chunks("src/config.json",'{"password":"long-secret-value"}'),[])
        self.assertEqual(code_chunks("src/output.js","// @generated\nconst x=1"),[])
        self.assertEqual(code_chunks("src/a.js","binary\x00data"),[])

    def test_cosine_handles_unnormalized_embeddings(self):
        self.assertAlmostEqual(cosine([.2,.4],[1,2]),1)
        self.assertEqual(cosine([0,0],[1,2]),0)

    @patch.dict(os.environ, {"LLM_PROVIDER":"gemini","EMBEDDING_PROVIDER":"local"})
    @patch("main.complete",return_value='{"answer":"","citations":[],"insufficient_evidence":true}')
    def test_explicit_abstention_has_no_citations(self, _complete):
        result=answer(RetrieveRequest(question="orders",documents=[{"id":"a","content":"Orders exist."}]))
        self.assertTrue(result["insufficient_evidence"])
        self.assertEqual(result["citations"],[])
    @patch.dict(os.environ, {"LLM_PROVIDER":"openai","OPENAI_API_KEY":"test-key"})
    @patch("main.http_json")
    def test_openai_provider(self, http):
        http.return_value={"choices":[{"message":{"content":'{"ok":true}'}}]}
        self.assertEqual(complete("system",{"password":"secret"}),'{"ok":true}')
        url,body,headers=http.call_args.args
        self.assertIn("openai.com",url)
        self.assertEqual(body["response_format"]["type"],"json_object")
        self.assertNotIn('"secret"',body["messages"][1]["content"])

    @patch.dict(os.environ, {"LLM_PROVIDER":"gemini","GEMINI_API_KEY":"test-key","EMBEDDING_PROVIDER":"gemini"})
    @patch("main.http_json")
    def test_gemini_provider_and_embedding(self, http):
        http.side_effect=[
            {"candidates":[{"content":{"parts":[{"text":'{"ok":true}'}]}}]},
            {"embedding":{"values":[0.0]*256}}]
        self.assertEqual(complete("system",{}),'{"ok":true}')
        self.assertEqual(len(embedding("hello")),256)
        self.assertIn("generateContent",http.call_args_list[0].args[0])
        self.assertIn("embedContent",http.call_args_list[1].args[0])

    @patch.dict(os.environ, {"LLM_PROVIDER":"openai","EMBEDDING_PROVIDER":"local"})
    @patch("main.complete",return_value='{"answer":"Unsupported [99]"}')
    def test_rejects_fabricated_citations(self, _complete):
        request=RetrieveRequest(question="checkout",documents=[{"id":"a","content":"Checkout stores orders."}])
        with self.assertRaises(HTTPException):
            answer(request)

    @patch.dict(os.environ, {"LLM_PROVIDER":"local","EMBEDDING_PROVIDER":"local"})
    def test_followup_evidence_and_fallback_label(self):
        result=answer(RetrieveRequest(question="checkout",documents=[{"id":"a","content":"Checkout stores orders."}]))
        self.assertEqual(result["provider"],"local-extractive")
        self.assertEqual(result["citations"][0]["number"],1)

    @patch.dict(os.environ, {"LLM_PROVIDER":"openai"})
    @patch("main.complete",return_value='{"summary":"x","hypotheses":[],"recommendations":[],"missing_information":[],"citations":["invented"],"provider":"openai"}')
    def test_rejects_unknown_investigation_evidence(self, _complete):
        with self.assertRaises(HTTPException):
            investigate({"incident":{},"telemetry":[]})

    @patch("main.complete",side_effect=['{"answer":', '```json\n{"answer":"Grounded"}\n```'])
    def test_structured_retries_malformed_and_accepts_fenced_json(self, _complete):
        result=structured("test","system",{},ANSWER_SCHEMA,lambda value:value["answer"])
        self.assertEqual(result,"Grounded")

    @patch("main.complete",return_value='{"answer":')
    def test_structured_rejects_incomplete_response(self, _complete):
        with self.assertRaises(HTTPException) as error:
            structured("test","system",{},ANSWER_SCHEMA,lambda value:value["answer"])
        self.assertEqual(error.exception.status_code,502)
        self.assertEqual(error.exception.detail["code"],"model_validation")

    @patch.dict(os.environ, {"LLM_PROVIDER":"gemini"})
    @patch("main.complete",return_value='{"summary":"Database error","hypotheses":[{"title":"Pool pressure","confidence":0.5,"explanation":"Check the pool","evidence_ids":["E1"]}],"recommendations":[],"missing_information":[],"citations":["E1"],"source_references":[]}')
    def test_report_resolves_only_supplied_aliases(self, _complete):
        result=investigate({"telemetry":[{"id":"real-record-id","message":"Database error"}]})
        self.assertEqual(result["citations"],["real-record-id"])
        self.assertIn("real-record-id",result["evidence"])

    @patch.dict(os.environ, {"LLM_PROVIDER":"gemini","EMBEDDING_PROVIDER":"local"})
    @patch("main.complete",return_value='{"answer":"Orders are stored.","citations":[1],"insufficient_evidence":false}')
    def test_answer_resolves_valid_passage_numbers(self, _complete):
        result=answer(RetrieveRequest(question="orders",documents=[{"id":"a","content":"Orders are stored."}]))
        self.assertEqual(result["citations"][0]["id"],"a")
        self.assertIn("[1]",result["answer"])

    @patch.dict(os.environ, {"LLM_PROVIDER":"local","EMBEDDING_PROVIDER":"local"})
    def test_answer_deduplicates_identical_passages(self):
        result=answer(RetrieveRequest(question="orders",documents=[
            {"id":"a","content":"Orders are stored."},{"id":"b","content":"Orders are stored."}]))
        self.assertEqual(len(result["citations"]),1)

    def test_external_context_redaction(self):
        self.assertNotIn("supersecret",redact("password=supersecret"))
        self.assertEqual(redact({"api_key":"value"}),{"api_key":"[REDACTED]"})

    @patch.dict(os.environ, {"EMBEDDING_PROVIDER":"local"})
    def test_page_locations(self):
        parts=chunks("[Page 1]\nFirst page.\n\n[Page 2]\nSecond page.")
        self.assertEqual([p["page"] for p in parts],[1,2])
    @patch.dict(os.environ, {"EMBEDDING_PROVIDER":"local","LLM_PROVIDER":"local"})
    def test_chunk_and_retrieve(self):
        text="Checkout stores orders. " * 150
        parts=chunks(text)
        self.assertGreater(len(parts),1)
        self.assertEqual(len(parts[0]["embedding"]),256)
        self.assertAlmostEqual(sum(v*v for v in embedding("checkout")),1,places=5)
        found=retrieve("checkout orders",[{"id":"a","content":"Checkout stores orders.","embedding":local_embedding("Checkout stores orders.")},
            {"id":"b","content":"Catalog lists products.","embedding":local_embedding("Catalog lists products.")}])
        self.assertEqual(found[0]["id"],"a")

    @patch.dict(os.environ, {"LLM_PROVIDER":"local"})
    def test_investigation_citations_are_observed(self):
        report=investigate({"incident":{"service":"orders"},"telemetry":[
            {"id":"sample-1","status":"error","message":"Database connection pool exhausted","kind":"log"}]})
        self.assertEqual(report["hypotheses"][0]["evidence_ids"],["sample-1"])
        self.assertIn("sample-1",report["evidence"])
        self.assertEqual(investigate({"incident":{},"telemetry":[]})["hypotheses"],[])

if __name__=="__main__":
    unittest.main()
