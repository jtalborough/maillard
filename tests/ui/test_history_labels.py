import os
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from maillard.core.config import MaillardConfig
from maillard.db.models import Roast
from maillard.driver.simulator import SimulatorDriver
from maillard.mcp.state import ApplicationState
from maillard.web.routes import create_router

playwright = pytest.importorskip("playwright.async_api")


@pytest.mark.asyncio
async def test_history_labels_in_browser(mongo_db):
    state = ApplicationState(config=MaillardConfig(zebra_host="mock-printer"))
    state.driver = SimulatorDriver()
    await state.driver.connect("simulator")
    app = FastAPI()
    app.state.maillard = state
    app.include_router(create_router())
    roast = await Roast(
        code="K7Q2MX", status="completed", roasted_weight_grams=720, bags_packed=1,
        site_synced_at="2026-10-01", site_synced_code="K7Q2MX", site_published=True,
    ).insert()
    scripts = Path("src/maillard/web/static/js")
    shell = """
    <meta charset="utf-8">
    <style>
      * {box-sizing:border-box} .hidden {display:none} .w-full {width:100%}
      .grid {display:grid} .grid-cols-2 {grid-template-columns:repeat(2,minmax(0,1fr))}
      .col-span-2 {grid-column:span 2} .flex {display:flex} .flex-wrap {flex-wrap:wrap}
      .min-w-0 {min-width:0} .break-all {word-break:break-all}
    </style>
    <div id="drawer-body"></div>
    <script>const App={logEvent(){},formatTime:String}, Cuppings={renderList(){}}</script>
    <script src="/api.js"></script><script src="/history.js"></script>
    <script>History.render(document.getElementById('drawer-body'))</script>
    """
    async with (
        playwright.async_playwright() as pw,
        AsyncClient(transport=ASGITransport(app=app), base_url="https://example.test") as client,
    ):
        async def intercept(route):
            req = route.request
            path = urlsplit(req.url).path
            if path == "/":
                await route.fulfill(body=shell, content_type="text/html")
            elif path in ("/api.js", "/history.js"):
                await route.fulfill(path=scripts / path[1:], content_type="text/javascript")
            elif path.startswith("/api/") and not path.endswith("/sync"):
                response = await client.request(req.method, path, content=req.post_data,
                                                headers={"content-type": "application/json"})
                await route.fulfill(status=response.status_code, json=response.json())
            else:
                await route.fulfill(json={})

        browser = await pw.chromium.launch(executable_path=os.getenv("CHROME"))
        page = await browser.new_page(viewport={"width": 320, "height": 680})
        page.set_default_timeout(5000)
        await page.route("**/*", intercept)
        page.on("dialog", lambda dialog: dialog.accept())
        with patch("maillard.web.label_service.send_to_printer") as send:
            await page.goto("https://example.test/")
            await page.get_by_text("1 remaining").click()
            await page.fill("#label-title-override", "Edited lot")
            await page.fill("#label-net-weight", "360")
            await page.fill("#label-drop-override", "RB012")
            await page.get_by_text("Back").click()
            await page.get_by_text("1 remaining").click()
            assert await page.input_value("#label-title-override") == "Edited lot"
            await page.reload()
            await page.get_by_text("1 remaining").click()
            assert await page.input_value("#label-net-weight") == "360"
            await page.fill("#label-drop-override", "!")
            await page.click("#save-draft")
            await page.get_by_text("Enter a drop", exact=False).first.wait_for()
            assert await page.input_value("#label-title-override") == "Edited lot"
            await page.fill("#label-drop-override", "RB012")
            await page.click("#save-draft")
            await page.get_by_text("Draft saved").wait_for()
            assert (await Roast.get(roast.id)).label_draft.coffee_name == "Edited lot"
            await page.evaluate("localStorage.clear()")
            await page.reload()
            await page.get_by_text("1 remaining").click()
            assert await page.input_value("#label-title-override") == "Edited lot"
            await page.fill("#label-net-weight", "360")
            send.assert_not_called()
            await page.locator("#btn-print-label:enabled").evaluate("(b) => {b.click(); b.click()}")
            await page.get_by_text("0 remaining").wait_for()
            send.assert_called_once()
            await page.fill("#label-title-override", "Another lot")
            await page.get_by_text("Preview saved label").click()
            await page.get_by_text("Saved label · bag 1").wait_for()
            await page.get_by_text("Reprint exact label").click()
            await page.get_by_text("Reprint · submitted").wait_for()
            assert send.call_count == 2
            assert send.call_args_list[0] == send.call_args_list[1]
            assert (await Roast.get(roast.id)).bag_weights_grams == [360]
            assert await page.is_disabled("#btn-print-label")
            await page.get_by_text("Edit as copy").last.click()
            await page.get_by_text("EDIT COPY").wait_for()
            assert await page.input_value("#label-title-override") == "Edited lot"
            assert await page.is_disabled("#label-net-weight")
            await page.fill("#label-title-override", "Corrected lot")
            await page.get_by_text("Preview correction").click()
            await page.get_by_text("Correction · bag 1").wait_for()
            await page.get_by_text("Print corrected label").click()
            await page.get_by_text("Correction · submitted").wait_for()
            assert send.call_count == 3 and send.call_args_list[2] != send.call_args_list[0]
            assert (await Roast.get(roast.id)).bag_weights_grams == [360]
            await page.get_by_text("Back to new bag draft").click()
            await page.get_by_text("EDIT LABEL DRAFT").wait_for()
            assert await page.input_value("#label-title-override") == "Another lot"
            assert await page.locator("#labels").evaluate("(e) => e.scrollWidth <= e.clientWidth")
        await browser.close()
    await state.driver.disconnect()
