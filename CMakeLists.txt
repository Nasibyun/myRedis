cmake_minimum_required(VERSION 3.16)
project(myredis VERSION 2.0.0 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(MSVC)
    add_compile_options(/utf-8 /W4)
else()
    add_compile_options(-Wall -Wextra -Wpedantic)
endif()

add_library(myredis_core STATIC
    src/database/database.cpp
    src/parser/parser.cpp
    src/protocol/protocol.cpp
    src/commands/command_handler.cpp
    src/networking/server.cpp
    src/networking/client.cpp
    src/persistence/persistence.cpp
    src/pubsub/pubsub.cpp
    src/config/config.cpp
    src/resp/resp.cpp
)
target_include_directories(myredis_core PUBLIC include)
find_package(Threads REQUIRED)
target_link_libraries(myredis_core PUBLIC Threads::Threads)
if(WIN32)
    target_link_libraries(myredis_core PUBLIC ws2_32)
    target_compile_definitions(myredis_core PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN)
endif()
add_executable(myredis-server src/server/main.cpp)
add_executable(myredis-cli src/client/main.cpp)
target_link_libraries(myredis-server PRIVATE myredis_core)
target_link_libraries(myredis-cli PRIVATE myredis_core)
install(TARGETS myredis-server myredis-cli RUNTIME DESTINATION bin)

include(CTest)
if(BUILD_TESTING)
    foreach(name database parser protocol persistence pubsub transactions config resp)
        add_executable(test_${name} tests/test_${name}.cpp)
        target_link_libraries(test_${name} PRIVATE myredis_core)
        # The original tests use assert(), including calls with side effects.
        if(MSVC)
            target_compile_options(test_${name} PRIVATE /UNDEBUG)
        else()
            target_compile_options(test_${name} PRIVATE -UNDEBUG)
        endif()
        add_test(NAME ${name} COMMAND test_${name})
    endforeach()
endif()

if(BUILD_TESTING)
    find_package(Python3 COMPONENTS Interpreter QUIET)
    find_program(NODE_EXECUTABLE node)
    if(Python3_Interpreter_FOUND)
        add_test(NAME tcp_integration COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/integration.py $<TARGET_FILE:myredis-server> tcp)
        if(NODE_EXECUTABLE)
            add_test(NAME web_integration COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/tests/integration.py $<TARGET_FILE:myredis-server> web ${NODE_EXECUTABLE})
        endif()
    endif()
endif()
