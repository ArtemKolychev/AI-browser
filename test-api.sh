#!/bin/bash

# AI Browser Agent - API Test Script

API_URL="http://localhost:3001"

echo "=== AI Browser Agent - API Test ==="
echo ""

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Test 1: Health check
echo -e "${YELLOW}Test 1: Health Check${NC}"
response=$(curl -s ${API_URL}/health)
if [[ $response == *"ok"* ]]; then
    echo -e "${GREEN}✓ Health check passed${NC}"
else
    echo -e "${RED}✗ Health check failed${NC}"
    exit 1
fi
echo ""

# Test 2: Create task
echo -e "${YELLOW}Test 2: Create Task${NC}"
response=$(curl -s -X POST ${API_URL}/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Go to Google homepage and take a screenshot",
    "url": "https://google.com",
    "maxSteps": 3,
    "debug": true
  }')

TASK_ID=$(echo $response | grep -o '"taskId":"[^"]*' | cut -d'"' -f4)

if [ -z "$TASK_ID" ]; then
    echo -e "${RED}✗ Failed to create task${NC}"
    echo "Response: $response"
    exit 1
fi

echo -e "${GREEN}✓ Task created: ${TASK_ID}${NC}"
echo ""

# Test 3: Get task status
echo -e "${YELLOW}Test 3: Wait and Check Task Status${NC}"
echo "Waiting for task to complete (max 60 seconds)..."

for i in {1..60}; do
    sleep 1
    response=$(curl -s ${API_URL}/api/task/${TASK_ID})
    status=$(echo $response | grep -o '"status":"[^"]*' | cut -d'"' -f4)

    if [[ $status == "completed" ]]; then
        echo -e "${GREEN}✓ Task completed successfully${NC}"
        echo ""
        echo "Task details:"
        echo $response | python3 -m json.tool 2>/dev/null || echo $response
        break
    elif [[ $status == "failed" ]]; then
        echo -e "${RED}✗ Task failed${NC}"
        echo $response | python3 -m json.tool 2>/dev/null || echo $response
        exit 1
    fi

    echo -n "."
done

if [[ $status != "completed" ]]; then
    echo ""
    echo -e "${RED}✗ Task timeout (still running)${NC}"
    exit 1
fi

echo ""
echo -e "${GREEN}=== All tests passed! ===${NC}"
