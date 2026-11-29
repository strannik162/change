cmake_minimum_required(VERSION 3.10)
project(tas_search_plugin C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED TRUE)

set(HOST_APP_DIR "" CACHE PATH "Path to the FrameTee project root")
if(NOT HOST_APP_DIR)
    message(FATAL_ERROR "Please provide the path to the host application root via -DHOST_APP_DIR=../..")
endif()

get_filename_component(TAS_HOST_DIR "${HOST_APP_DIR}" REALPATH BASE_DIR "${CMAKE_CURRENT_SOURCE_DIR}")

add_library(${PROJECT_NAME} SHARED
    "${CMAKE_CURRENT_SOURCE_DIR}/tas_search.c"
    "${CMAKE_CURRENT_SOURCE_DIR}/tas_beam.c"
    "${CMAKE_CURRENT_SOURCE_DIR}/tas_evo.c"
)

target_include_directories(${PROJECT_NAME} PRIVATE
    "${TAS_HOST_DIR}/include"
    "${TAS_HOST_DIR}/src/plugins"
    "${TAS_HOST_DIR}/libs/cglm/include"
    "${TAS_HOST_DIR}/libs/cimgui"
    "${TAS_HOST_DIR}/libs/cimgui/imgui"
    "${CMAKE_CURRENT_SOURCE_DIR}"
)

# cimgui declares the plain ImVec2 / ImGuiWindowFlags types only with this; the
# host builds itself with it too (see the editor's own CMakeLists).
target_compile_definitions(${PROJECT_NAME} PRIVATE CIMGUI_DEFINE_ENUMS_AND_STRUCTS=1)

target_compile_options(${PROJECT_NAME} PRIVATE
    $<$<AND:$<COMPILE_LANGUAGE:C>,$<OR:$<C_COMPILER_ID:GNU>,$<C_COMPILER_ID:Clang>>>:-Wall;-Wextra>
    $<$<C_COMPILER_ID:MSVC>:/W4>
)

# The search is a lot of float geometry; contract nowhere, so a branch that the
# editor replays gives the same bits it was found with.
target_compile_options(${PROJECT_NAME} PRIVATE
    $<$<OR:$<C_COMPILER_ID:GNU>,$<C_COMPILER_ID:Clang>>:-ffp-contract=off>
)

if(WIN32)
    if(TARGET frametee)
        target_link_libraries(${PROJECT_NAME} PRIVATE frametee)
    else()
        target_link_libraries(${PROJECT_NAME} PRIVATE
            "${TAS_HOST_DIR}/build/$<IF:$<BOOL:${CMAKE_CONFIGURATION_TYPES}>,$<CONFIG>,${CMAKE_BUILD_TYPE}>/frametee.lib"
        )
    endif()
endif()

# Installing this subdirectory as part of FrameTee is handled centrally by the
# host; a standalone build copies beside it, as the example plugin does.
if(CMAKE_SOURCE_DIR STREQUAL PROJECT_SOURCE_DIR)
    install(TARGETS ${PROJECT_NAME}
        RUNTIME DESTINATION "${TAS_HOST_DIR}/build/plugins"
        LIBRARY DESTINATION "${TAS_HOST_DIR}/build/plugins"
    )
endif()
